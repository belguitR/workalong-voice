import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, Team, type ChatInputCommandInteraction, type Message, type MessageCreateOptions, type VoiceBasedChannel } from "discord.js";
import { joinVoiceChannel, EndBehaviorType, VoiceConnectionStatus, AudioPlayerStatus, NoSubscriberBehavior, entersState, createAudioPlayer, createAudioResource, StreamType, type VoiceConnection } from "@discordjs/voice";
import { Readable } from "node:stream";
import prism from "prism-media";
import { EditApproval } from "./editApproval.js";
import { Conversation } from "../core/conversation.js";
import { Session } from "../core/session.js";
import type { AssistantPort, Speaker, SpeechPort, TranscriberPort } from "../core/types.js";

const END_OF_SPEECH_MS = 600;
const LONGEST_SPEECH_MS = 30_000;
interface Call { session: Session; connection: VoiceConnection; conversation: Conversation; stopPlayback: () => void }

export class DiscordAdapter {
  private readonly client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
  private readonly calls = new Map<string, Call>();
  private readonly joining = new Map<string, Promise<void>>();
  private readonly approvals = new EditApproval();
  constructor(private readonly token: string, private readonly clientId: string, private readonly assistant: AssistantPort, private readonly speech: SpeechPort, private readonly transcriber: TranscriberPort) {}

  async start() {
    this.client.on("error", error => console.error(`[discord] client error: ${error.message}`));
    this.client.on("shardError", (error, shardId) => console.error(`[discord] gateway shard ${shardId} error: ${error.message}`));
    this.client.on("shardReconnecting", shardId => console.warn(`[discord] gateway shard ${shardId} reconnecting`));
    this.client.on("shardResume", shardId => console.info(`[discord] gateway shard ${shardId} resumed`));
    this.client.on("shardDisconnect", (_event, shardId) => console.warn(`[discord] gateway shard ${shardId} disconnected`));
    const ready = new Promise<void>(resolveReady => {
      this.client.once("clientReady", client => {
        console.info(`[discord] ready as ${client.user.tag}`);
        resolveReady();
      });
    });
    const rest = new REST({ version: "10" }).setToken(this.token);
    const commands = [
      new SlashCommandBuilder().setName("join").setDescription("Join your voice channel and authorize this session"),
      new SlashCommandBuilder().setName("leave").setDescription("End the authorized session and leave voice"),
      new SlashCommandBuilder().setName("mute").setDescription("Toggle whether the bot processes incoming voice audio"),
      new SlashCommandBuilder().setName("status").setDescription("Show the voice session status"),
    ].map(c => c.toJSON());
    await rest.put(Routes.applicationCommands(this.clientId), { body: commands });
    // An error nobody handles would end the whole bot, so each entry point reports its own.
    this.client.on("interactionCreate", i => {
      if (i.isChatInputCommand()) this.command(i).catch(error => console.error(`[discord] /${i.commandName} failed: ${describe(error)}`));
      else if (i.isButton()) this.approvals.handleButton(i).catch(error => console.error(`[approval] button failed: ${describe(error)}`));
    });
    this.client.on("messageCreate", m => { if (!m.author.bot && m.guild && m.content.startsWith("!ask ")) this.textPrompt(m); });
    await this.client.login(this.token);
    await ready;
    // Edits change files on the owner's PC, so only the Discord application's owner may approve them.
    const owner = (await this.client.application!.fetch()).owner;
    this.approvals.setOwner((owner instanceof Team ? owner.ownerId : owner?.id) ?? undefined);
    console.info("[discord] gateway ready");
  }

  stop() {
    for (const guildId of [...this.calls.keys()]) this.endCall(guildId);
    void this.client.destroy();
  }

  private async command(i: ChatInputCommandInteraction) {
    if (!i.guild || !i.member || !i.channel) { await i.reply({ content: "Use this inside a server.", ephemeral: true }); return; }
    const guildId = i.guild.id;
    if (i.commandName === "join") {
      await i.deferReply();
      // Two at once would leave the first session running unseen, so each waits for the one before.
      const joined = (this.joining.get(guildId) ?? Promise.resolve()).catch(() => undefined).then(() => this.join(i, guildId));
      this.joining.set(guildId, joined);
      await joined;
      return;
    }
    const call = this.calls.get(guildId);
    if (!call) { await i.reply("No active session."); return; }
    const { session } = call;
    if (i.commandName === "leave") {
      this.endCall(guildId);
      await i.reply("Session ended; authorization revoked and I left voice.");
    } else if (i.commandName === "mute") {
      session.muted = !session.muted;
      await i.reply(session.muted ? "Voice input muted." : "Voice input unmuted.");
    } else {
      await i.reply(`Active in <#${session.channelId}> for ${session.allowed.size} authorized members; voice is ${session.muted ? "muted" : "live"}.`);
    }
  }

  private async join(i: ChatInputCommandInteraction, guildId: string) {
    const guild = i.guild!;
    const member = await guild.members.fetch(i.user.id);
    const voice = member.voice.channel;
    if (!voice) { await i.editReply("Join a voice channel first, then run /join again."); return; }
    this.endCall(guildId);
    console.info(`[voice] joining channel=${voice.id} guild=${guildId}`);
    const connection = joinVoiceChannel({ channelId: voice.id, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false });
    connection.on("error", (error: Error) => console.error(`[voice] connection error: ${error.message}`));
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (error) {
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
      console.error(`[voice] join failed: ${describe(error)}`);
      await i.editReply("I could not connect to voice. Check the bot logs, then try /join again.");
      return;
    }
    const people: Speaker[] = voice.members.filter(m => !m.user.bot).map(m => ({ id: m.id, displayName: m.displayName }));
    const session = new Session(guildId, voice.id, { id: i.user.id, displayName: member.displayName }, people);
    const { play, stopPlayback } = this.playback(connection);
    const conversation = new Conversation(session.id, this.assistant, this.speech, this.transcriber, {
      play,
      stopPlayback,
      post: text => this.send(i.channelId, { content: text.slice(0, 1900), allowedMentions: { parse: [] } }),
      approveEdit: (speaker, text) => this.approvals.request(guildId, speaker, text, async message => (await this.sendable(i.channelId)).send(message)),
      cancelApproval: () => this.approvals.cancel(guildId),
      otherNames: speakerId => [...voice.members.values()].filter(m => m.id !== speakerId && !m.user.bot).map(m => m.displayName),
    });
    this.calls.set(guildId, { session, connection, conversation, stopPlayback });
    conversation.start();
    this.listen(connection, voice, session, conversation);
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      // Discord often reconnects by itself, for example when the bot is moved to another channel.
      Promise.race([entersState(connection, VoiceConnectionStatus.Signalling, 5_000), entersState(connection, VoiceConnectionStatus.Connecting, 5_000)])
        .catch(() => { if (this.calls.get(guildId)?.connection === connection) { console.warn("[voice] disconnected; session ended"); this.endCall(guildId); } });
    });
    console.info(`[voice] session ready channel=${voice.id} authorized=${people.length}`);
    await i.editReply(`Session started for ${people.length} people in <#${voice.id}>. Say **"Workalong"** and your request, and I'll answer. Say **"Workalong, stop"** to interrupt me.`);
  }

  private endCall(guildId: string) {
    const call = this.calls.get(guildId);
    if (!call) return;
    this.calls.delete(guildId);
    call.conversation.close();
    if (!this.calls.size) this.transcriber.stop?.();
    if (call.connection.state.status !== VoiceConnectionStatus.Destroyed) call.connection.destroy();
  }

  // Records each person separately, so one person talking never hides another.
  private listen(connection: VoiceConnection, voice: VoiceBasedChannel, session: Session, conversation: Conversation) {
    const recording = new Set<string>();
    connection.receiver.speaking.on("start", userId => {
      if (session.muted || recording.has(userId) || !session.permits(userId)) return;
      const member = voice.members.get(userId);
      if (!member || member.user.bot) return;
      recording.add(userId);
      conversation.startedTalking(userId);
      const startedAt = Date.now();
      const chunks: Buffer[] = [];
      const audio = connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: END_OF_SPEECH_MS } });
      const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(limit);
        recording.delete(userId);
        audio.destroy();
        decoder.destroy();
        void conversation.heard({ id: member.id, displayName: member.displayName }, session.muted ? Buffer.alloc(0) : toMono(Buffer.concat(chunks)), startedAt);
      };
      const limit = setTimeout(finish, LONGEST_SPEECH_MS);
      const failed = (error: Error) => { console.error(`[voice] audio error for ${member.displayName}: ${error.message}`); finish(); };
      decoder.on("data", (chunk: Buffer) => { if (!finished) chunks.push(Buffer.from(chunk)); });
      decoder.on("end", finish);
      decoder.on("error", failed);
      audio.on("error", failed);
      audio.on("close", () => setTimeout(finish, 200)); // Covers a stream that closes without ending.
      audio.pipe(decoder);
    });
  }

  private playback(connection: VoiceConnection) {
    // By default a player pauses while the connection drops, and a reply would then never finish.
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
    player.on("error", error => console.error(`[voice] playback failed: ${error.message}`)); // It then turns idle.
    connection.subscribe(player);
    const play = (pcm: Buffer) => new Promise<void>(resolve => {
      player.once(AudioPlayerStatus.Idle, () => resolve());
      player.play(createAudioResource(Readable.from([pcm]), { inputType: StreamType.Raw }));
    });
    return { play, stopPlayback: () => { player.stop(true); } };
  }

  private textPrompt(m: Message) {
    const call = this.calls.get(m.guild!.id);
    const text = m.content.slice("!ask ".length).trim();
    if (!call || !text || !call.session.permits(m.author.id)) return;
    call.conversation.typed({ id: m.author.id, displayName: m.member?.displayName ?? m.author.username }, text);
  }

  private async sendable(channelId: string) {
    const channel = await this.client.channels.fetch(channelId);
    if (!channel?.isSendable()) throw new Error("I can't post in this channel");
    return channel;
  }
  private async send(channelId: string, message: MessageCreateOptions) { await (await this.sendable(channelId)).send(message); }
}

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

function toMono(stereo: Buffer): Buffer {
  const mono = Buffer.alloc(Math.floor(stereo.length / 4) * 2);
  for (let out = 0; out < mono.length; out += 2) mono.writeInt16LE(Math.round((stereo.readInt16LE(out * 2) + stereo.readInt16LE(out * 2 + 2)) / 2), out);
  return mono;
}
