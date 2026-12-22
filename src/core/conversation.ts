import { Attention, isRequest } from "./attention.js";
import type { AssistantPort, Reply, Speaker, SpeechPort, TranscriberPort } from "./types.js";

const BYTES_PER_MS = 96; // 48 kHz, 16-bit, mono
const MIN_SPEECH_MS = 300;
const MIN_PEAK = 400; // Quieter than this is background noise, not speech.
const CONTINUE_MS = 3_000;
const MAX_UNHEARD = 4;
const MAX_SPOKEN_CHARS = 900;

export interface CallPort {
  play(pcm: Buffer): Promise<void>; // Resolves when playback ends or is stopped.
  stopPlayback(): void;
  post(text: string): Promise<void>;
  approveEdit(speaker: Speaker, text: string): Promise<boolean>;
  cancelApproval(): void;
  otherNames(speakerId: string): string[];
}

interface Turn {
  speaker: Speaker;
  text: string;
  // Said before this but not answered yet; the new words may complete, correct or replace it.
  earlier?: string;
  named: boolean;
  endedAt: number;
  typed: boolean;
  spokenChars: number;
  // cancelled: say and post nothing more for this turn.
  cancelled: boolean;
  isEdit: boolean;
}

// Runs one call: works out who is talking to the bot, answers one request at a
// time, and speaks replies in order.
export class Conversation {
  private readonly attention = new Attention();
  private readonly talking = new Set<string>();
  private readonly phrases = new Map<string, Promise<Buffer>>();
  private hearing: Promise<unknown> = Promise.resolve();
  private unheard = 0;
  private active: Turn | undefined;
  private waiting: Turn | undefined;
  private edit: Turn | undefined; // Waiting for approval or running.
  private speaking: Promise<void> = Promise.resolve();
  private speechGeneration = 0;
  private closed = false;

  constructor(
    private readonly sessionId: string,
    private readonly assistant: AssistantPort,
    private readonly speech: SpeechPort,
    private readonly transcriber: TranscriberPort,
    private readonly call: CallPort,
  ) {}

  start() {
    this.assistant.startSession?.(this.sessionId);
    this.transcriber.start?.().catch(error => console.error(`[voice] could not load speech recognition: ${describe(error)}`));
    this.phrase("Yes?").catch(() => undefined);
  }

  close() {
    this.closed = true;
    this.waiting = undefined;
    for (const turn of [this.active, this.edit]) if (turn) turn.cancelled = true;
    this.call.cancelApproval();
    this.silence();
    this.assistant.endSession?.(this.sessionId);
  }

  startedTalking(speakerId: string) { this.talking.add(speakerId); }

  // One stretch of speech has ended. Recordings are transcribed one by one, in order.
  heard(speaker: Speaker, pcm: Buffer, startedAt: number): Promise<void> {
    this.talking.delete(speaker.id);
    if (this.closed || pcm.length < MIN_SPEECH_MS * BYTES_PER_MS || peak(pcm) < MIN_PEAK) return Promise.resolve();
    if (this.unheard >= MAX_UNHEARD) { console.warn("[voice] too much speech at once; skipped one recording"); return Promise.resolve(); }
    this.unheard++;
    const endedAt = Date.now();
    const heard = this.hearing.then(async () => {
      const transcript = await this.transcriber.transcribe(pcm);
      if (!this.closed) this.consider(speaker, transcript, startedAt, endedAt);
    }).catch(error => { if (!this.closed) console.error(`[voice] could not transcribe ${speaker.displayName}: ${describe(error)}`); }).finally(() => { this.unheard--; });
    this.hearing = heard;
    return heard;
  }

  // Typed with !ask, so it is always meant for the bot.
  typed(speaker: Speaker, text: string) {
    this.submit({ speaker, text, named: true, endedAt: Date.now(), typed: true, spokenChars: 0, cancelled: false, isEdit: false });
  }

  private consider(speaker: Speaker, transcript: string, startedAt: number, endedAt: number) {
    const turn = (text: string, named: boolean): Turn => ({ speaker, text, named, endedAt, typed: false, spokenChars: 0, cancelled: false, isEdit: false });
    const active = this.active;
    const decision = this.attention.decide(speaker.id, transcript, startedAt, this.call.otherNames(speaker.id), active?.speaker.id);
    if (decision.kind === "ignore") {
      // The same person kept talking before any answer, so what they say now counts most.
      const others = this.call.otherNames(speaker.id);
      if (active && this.canReplace(active, speaker) && (!others.length || startedAt - active.endedAt < CONTINUE_MS) && isRequest(transcript, others)) {
        this.replace(active, turn(transcript.trim(), active.named));
        return;
      }
      // Other people's words are neither logged nor sent anywhere.
      console.info(`[voice] not for the bot speaker=${speaker.displayName}`);
      return;
    }
    if (decision.kind === "stop") { this.stopEverything(); return; }
    if (decision.kind === "wake") {
      this.attention.expect(speaker.id, Date.now(), true);
      if (!active && !this.talking.has(speaker.id)) void this.say("Yes?").then(() => { if (!this.active && !this.closed) this.attention.expect(speaker.id, Date.now(), true); });
      return;
    }
    const next = turn(decision.text, decision.named);
    if (active && this.canReplace(active, speaker)) this.replace(active, next);
    else this.submit(next);
  }

  private canReplace(active: Turn, speaker: Speaker) {
    return !active.typed && !active.isEdit && !active.spokenChars && !active.cancelled && active.speaker.id === speaker.id;
  }

  private replace(active: Turn, next: Turn) {
    next.earlier = [active.earlier, active.text].filter(Boolean).join(" ");
    this.stopTurn(active);
    this.waiting = next;
  }

  private submit(turn: Turn) {
    if (this.closed) return;
    this.attention.clear();
    if (!this.active) { void this.run(turn); return; }
    // The answer is already being spoken: let the new request interrupt it.
    if (this.active.spokenChars) { this.stopTurn(this.active); this.waiting = turn; return; }
    if (this.waiting && !this.waiting.cancelled) void this.post(`I can only take one more question at a time, so I skipped **${this.waiting.speaker.displayName}**'s: ${this.waiting.text}`);
    this.waiting = turn;
  }

  private async run(turn: Turn) {
    this.active = turn;
    const startedAt = Date.now();
    console.info(`[chat] ${turn.speaker.displayName}: ${turn.text.replace(/[\r\n]+/g, " ").slice(0, 500)}`);
    if (this.edit && !turn.isEdit) void this.say("I'm still on that change, so this may take a moment.");
    try {
      let spoken: Promise<void> | undefined;
      const speak = (sentence: string) => {
        if (turn.cancelled || this.closed || turn.spokenChars >= MAX_SPOKEN_CHARS) return;
        if (!turn.spokenChars) console.info(`[voice] first sentence ready ms=${Date.now() - startedAt} since-speech-ended=${Date.now() - turn.endedAt}`);
        if (!turn.spokenChars) this.attention.answering(turn.speaker.id, turn.endedAt);
        turn.spokenChars += sentence.length;
        spoken = this.say(sentence);
      };
      const reply: Reply = await this.assistant.answer({
        speaker: turn.speaker, text: turn.text, sessionId: this.sessionId, named: turn.named, earlier: turn.earlier,
        approveEdit: () => this.approve(turn),
        onSpeech: speak,
      });
      if (turn.cancelled || this.closed) return;
      if (reply.ignored) { console.info("[voice] the assistant judged this was not for it"); return; }
      console.info(`[chat] assistant: ${reply.text.replace(/[\r\n]+/g, " ").slice(0, 500)}`);
      const posted = this.post(`**${turn.speaker.displayName}:** ${reply.text}`);
      if (!turn.spokenChars) speak(reply.speechText);
      await Promise.all([spoken, posted]);
      if (!turn.cancelled && !this.closed && !this.waiting && (this.active === turn || !this.active)) this.attention.expect(turn.speaker.id, Date.now(), reply.speechText.trim().endsWith("?"), !this.call.otherNames(turn.speaker.id).length);
    } catch (error) {
      if (turn.cancelled || this.closed) return;
      console.error(`[voice] turn failed speaker=${turn.speaker.displayName}: ${describe(error)}`);
      const tooLong = /too long/.test(describe(error));
      void this.post(tooLong ? "That took too long, so I stopped." : "Something went wrong with that one. Please try again.");
      await this.say(tooLong ? "Sorry, that took too long, so I stopped." : "Sorry, something went wrong. Please try again.");
    } finally {
      if (this.edit === turn) this.edit = undefined;
      this.release(turn);
    }
  }

  // Lets the next request start.
  private release(turn: Turn) {
    if (this.active !== turn) return;
    this.active = undefined;
    const next = this.waiting;
    this.waiting = undefined;
    if (next && !this.closed) void this.run(next);
  }

  private async approve(turn: Turn): Promise<boolean> {
    if (turn.cancelled || this.closed) return false;
    if (this.edit) {
      turn.cancelled = true;
      const text = "I already have a change in progress. Ask me again when that one is done.";
      void this.post(text);
      void this.say(text);
      return false;
    }
    this.edit = turn;
    turn.isEdit = true;
    void this.say("That would change files. The owner can approve it in the chat.");
    // Waiting for a person must not block other questions.
    this.release(turn);
    const approved = await this.call.approveEdit(turn.speaker, turn.text) && !turn.cancelled && !this.closed;
    if (!approved && this.edit === turn) this.edit = undefined;
    return approved;
  }

  private stopTurn(turn: Turn) {
    turn.cancelled = true;
    this.silence();
    // Cancelling reaches whatever Codex is running, so an approved edit is left alone.
    if (!this.edit) this.assistant.cancel?.(this.sessionId);
  }

  private stopEverything() {
    const wasBusy = Boolean(this.active || this.edit || this.waiting);
    this.waiting = undefined;
    for (const turn of [this.active, this.edit]) if (turn) turn.cancelled = true;
    this.attention.clear();
    this.call.cancelApproval();
    this.silence();
    this.assistant.cancel?.(this.sessionId);
    console.info("[voice] stopped on request");
    if (wasBusy) void this.say("Okay.");
  }

  private silence() { this.speechGeneration++; this.call.stopPlayback(); }

  // Prepares speech at once, but plays it only after everything said before it.
  private say(text: string): Promise<void> {
    const generation = this.speechGeneration;
    const audio = text.length < 80 && FIXED.has(text) ? this.phrase(text) : this.speech.synthesize(text);
    audio.catch(() => undefined); // Reported below, when its turn to play comes.
    const spoken = this.speaking.then(async () => {
      if (generation !== this.speechGeneration || this.closed) return;
      const pcm = await audio;
      if (generation !== this.speechGeneration || this.closed || !pcm.length) return;
      this.attention.said(text);
      await this.call.play(pcm);
    }).catch(error => console.error(`[voice] could not speak: ${describe(error)}`));
    this.speaking = spoken;
    return spoken;
  }

  private phrase(text: string): Promise<Buffer> {
    let audio = this.phrases.get(text);
    if (!audio) {
      audio = this.speech.synthesize(text);
      this.phrases.set(text, audio);
      audio.catch(() => this.phrases.delete(text));
    }
    return audio;
  }

  private post(text: string): Promise<void> {
    return this.call.post(text).catch(error => console.error(`[chat] could not post: ${describe(error)}`));
  }
}

const FIXED = new Set(["Yes?", "Okay."]);
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

function peak(pcm: Buffer): number {
  let highest = 0;
  for (let at = 0; at + 1 < pcm.length; at += 16) highest = Math.max(highest, Math.abs(pcm.readInt16LE(at)));
  return highest;
}
