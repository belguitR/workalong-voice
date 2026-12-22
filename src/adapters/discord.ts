import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { joinVoiceChannel, getVoiceConnection, EndBehaviorType, VoiceConnectionStatus, AudioPlayerStatus, entersState, createAudioPlayer, createAudioResource, StreamType } from "@discordjs/voice";
import { Readable } from "node:stream";
import prism from "prism-media";
import { Session } from "../core/session.js";
import type { AssistantPort, Speaker, SpeechPort, TranscriberPort } from "../core/types.js";

const EDIT_INTENT = /^\s*(edit|change|modify|update|fix|implement|add|remove|delete|refactor|write|create)\b|\b(?:please|can you|could you|would you|go ahead and)\s+(?:please\s+)?(?:edit|change|modify|update|fix|implement|add|remove|delete|refactor|write|create)\b/i;

export class DiscordAdapter {
  private readonly client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
  private readonly sessions = new Map<string, Session>();
  private readonly players = new Map<string, ReturnType<typeof createAudioPlayer>>();
  private readonly outputQueues = new Map<string, Promise<void>>();
  private readonly pendingPlayback = new Map<string, number>();
  private readonly busyGuilds = new Set<string>();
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
      new SlashCommandBuilder().setName("status").setDescription("Show voice cowork session status"),
    ].map(c => c.toJSON());
    await rest.put(Routes.applicationCommands(this.clientId), { body: commands });
    this.client.on("interactionCreate", i => { if (i.isChatInputCommand()) void this.command(i); });
    this.client.on("messageCreate", m => { if (!m.author.bot && m.guild && m.content.startsWith("!ask ")) void this.textPrompt(m); });
    await this.client.login(this.token);
      await ready;
      console.info("[discord] gateway ready");
  }
  private async command(i: ChatInputCommandInteraction) {
    if (!i.guild || !i.member || !i.channel) { await i.reply({ content: "Use this inside a server.", ephemeral: true }); return; }
    const guildId = i.guild.id;
    if (i.commandName === "join") {
        await i.deferReply();
      const member = await i.guild.members.fetch(i.user.id);
      const voice = member.voice.channel;
        if (!voice) { await i.editReply("Join a voice channel first, then run /join again."); return; }
          this.players.get(guildId)?.stop(true);
          this.players.delete(guildId);
          this.outputQueues.delete(guildId);
          getVoiceConnection(guildId)?.destroy();
        console.info(`[voice] joining channel=${voice.id} guild=${guildId}`);
        const connection = joinVoiceChannel({ channelId: voice.id, guildId, adapterCreator: i.guild.voiceAdapterCreator, selfDeaf: false });
        connection.on("error", (error: Error) => console.error(`[voice] connection error: ${error.message}`));
        try {
          await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
        } catch (error) {
          connection.destroy();
          console.error(`[voice] join failed: ${error instanceof Error ? error.message : String(error)}`);
          await i.editReply("I could not connect to voice. Check the bot logs, then try /join again.");
          return;
        }
      const people: Speaker[] = voice.members.filter(m => !m.user.bot).map(m => ({ id: m.id, displayName: m.displayName }));
      const session = new Session(guildId, voice.id, { id: i.user.id, displayName: member.displayName }, people);
      this.sessions.set(guildId, session);
      connection.receiver.speaking.on("start", userId => {
        if (session.muted || !session.permits(userId)) return;
        if (this.busyGuilds.has(guildId)) {
          console.info(`[voice] ignored overlapping input guild=${guildId}`);
          return;
        }
        const member = voice.members.get(userId);
        if (!member || member.user.bot) return;
        this.busyGuilds.add(guildId);
        let released = false;
        const releaseTurn = () => {
          if (released) return;
          released = true;
          this.busyGuilds.delete(guildId);
        };
        const captureTimeout = setTimeout(() => {
          console.warn(`[voice] capture timed out speaker=${member.displayName}`);
          audio.destroy(new Error("Voice capture timed out"));
          releaseTurn();
        }, 30_000);
          console.info(`[voice] speech started speaker=${member.displayName}`);
          const audio = connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 600 } });
        const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
        const chunks: Buffer[] = [];
        decoder.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        audio.on("error", (error: Error) => { clearTimeout(captureTimeout); console.error(`[voice] audio stream error for ${member.displayName}: ${error.message}`); releaseTurn(); });
        decoder.on("error", (error: Error) => { clearTimeout(captureTimeout); console.error(`[voice] Opus decoder error for ${member.displayName}: ${error.message}`); releaseTurn(); });
        decoder.on("end", () => {
          clearTimeout(captureTimeout);
          const stereo = Buffer.concat(chunks);
          if (!stereo.length) { releaseTurn(); return; }
          // Decode/mix Discord stereo audio to mono PCM for local whisper.cpp.
          const mono = Buffer.alloc(stereo.length / 2);
          for (let at = 0, out = 0; at + 3 < stereo.length; at += 4, out += 2) mono.writeInt16LE(Math.round((stereo.readInt16LE(at) + stereo.readInt16LE(at + 2)) / 2), out);
          const speaker = { id: member.id, displayName: member.displayName };
            const turnStartedAt = Date.now();
          void this.transcriber.transcribe(mono).then(async transcript => {
            if (!transcript) return;
                console.info(`[chat] ${speaker.displayName}: ${transcript.replace(/[\r\n]+/g, " ").slice(0, 500)}`);
                console.info(`[voice] transcription ready speaker=${speaker.displayName} chars=${transcript.length} ms=${Date.now() - turnStartedAt}`);
              const answerStartedAt = Date.now();
            const reply = await this.assistant.answer({ speaker, text: transcript, sessionId: session.id });
                console.info(`[chat] assistant: ${reply.text.replace(/[\r\n]+/g, " ").slice(0, 500)}`);
              console.info(`[voice] answer ready speaker=${speaker.displayName} ms=${Date.now() - answerStartedAt}`);
            // Text arrives as soon as Codex returns instead of waiting for local Piper synthesis.
            await this.sendMessage(i.channelId, `**${speaker.displayName}:** ${reply.text.slice(0, 1700)}`);
              const speechStartedAt = Date.now();
            const pcm = await this.speech.synthesize(reply.speechText.slice(0, 1200));
              console.info(`[voice] speech synthesized speaker=${speaker.displayName} ms=${Date.now() - speechStartedAt}`);
            await this.playPcm(connection, pcm);
          }).catch(error => console.error(`[voice] turn failed speaker=${speaker.displayName}: ${error instanceof Error ? error.message : String(error)}`)).finally(releaseTurn);
        });
        audio.pipe(decoder);
      });
        console.info(`[voice] session ready channel=${voice.id} authorized=${people.length}`);
        await i.editReply(`Session started. Authorized ${people.length} people currently in <#${voice.id}> for this session.`);
      return;
    }
    if (i.commandName === "leave") {
        this.sessions.delete(guildId);
        this.busyGuilds.delete(guildId);
        this.players.get(guildId)?.stop(true);
        this.players.delete(guildId);
        this.outputQueues.delete(guildId);
        getVoiceConnection(guildId)?.destroy();
      await i.reply("Session ended; authorization revoked and I left voice."); return;
    }
    const session = this.sessions.get(guildId);
    if (i.commandName === "mute") {
      if (!session) { await i.reply("No active session."); return; }
      session.muted = !session.muted;
      await i.reply(session.muted ? "Voice input muted." : "Voice input unmuted.");
      return;
    }
    await i.reply(session ? `Active in <#${session.channelId}> for ${session.allowed.size} authorized members; voice is ${session.muted ? "muted" : "live"}.` : "No active session.");
  }
  private async textPrompt(m: import("discord.js").Message) {
    const session = this.sessions.get(m.guild!.id);
    if (!session || !session.permits(m.author.id)) return;
    const speaker = { id: m.author.id, displayName: m.member?.displayName ?? m.author.username };
    const text = m.content.slice("!ask ".length).trim();
    if (!text) return;
    try {
      const reply = await this.assistant.answer({ speaker, text, sessionId: session.id });
      await m.reply(reply.text.slice(0, 1900));
      const pcm = await this.speech.synthesize(reply.speechText.slice(0, 1200));
        const connection = getVoiceConnection(m.guild!.id);
        if (connection) await this.playPcm(connection, pcm);
    } catch (error) {
      await m.reply(`Task failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
    private playPcm(connection: ReturnType<typeof getVoiceConnection>, pcm: Buffer): Promise<void> {
      if (!connection || pcm.length === 0) return Promise.resolve();
      const guildId = connection.joinConfig.guildId;
      const pending = this.pendingPlayback.get(guildId) ?? 0;
      if (pending >= 1) {
        console.warn(`[voice] dropped playback because the server output is busy guild=${guildId}`);
        return Promise.resolve();
      }
      this.pendingPlayback.set(guildId, pending + 1);
      let player = this.players.get(guildId);
      if (!player) {
        player = createAudioPlayer();
        this.players.set(guildId, player);
        connection.subscribe(player);
      }
      const previous = this.outputQueues.get(guildId) ?? Promise.resolve();
      const current = previous.catch(() => undefined).then(() => new Promise<void>((resolveOutput, rejectOutput) => {
        const onIdle = () => { cleanup(); resolveOutput(); };
        const onError = (error: Error) => { cleanup(); rejectOutput(error); };
        const cleanup = () => {
          player!.off(AudioPlayerStatus.Idle, onIdle);
          player!.off("error", onError);
        };
        player!.once(AudioPlayerStatus.Idle, onIdle);
        player!.once("error", onError);
        try {
          player!.play(createAudioResource(Readable.from([pcm]), { inputType: StreamType.Raw }));
        } catch (error) {
          cleanup();
          rejectOutput(error);
        }
      }));
      this.outputQueues.set(guildId, current);
      void current.catch(error => console.error(`[voice] playback failed: ${error instanceof Error ? error.message : String(error)}`)).finally(() => {
        const remaining = Math.max(0, (this.pendingPlayback.get(guildId) ?? 1) - 1);
        if (remaining === 0) this.pendingPlayback.delete(guildId);
        else this.pendingPlayback.set(guildId, remaining);
        if (this.outputQueues.get(guildId) === current) this.outputQueues.delete(guildId);
      });
      return current;
  }
  private async sendMessage(channelId: string, text: string) {
    const channel = await this.client.channels.fetch(channelId);
    const send = (channel as { send?: (content: string) => Promise<unknown> } | null)?.send;
    if (send) await send.call(channel, text.slice(0, 1900));
  }
}
