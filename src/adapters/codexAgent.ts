import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { buildCodexArgs, buildCodexEnv, EDIT_PROFILE, READ_PROFILE } from "./codexProcess.js";
import { describeAction } from "./codexActions.js";
import { CodexServer } from "./codexServer.js";
import { CHAT_MARKER, parseReply, SentenceStream, SKIP_MARKER } from "../core/spokenReply.js";
import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "../core/types.js";

const INSTRUCTIONS = `You are Workalong, a voice assistant in a Discord call about this project. Several people may speak; each request names its speaker. Requests are speech-recognition transcripts, so work out what was meant when a word looks misheard, and ask one short question if it is still unclear.
Your reply is spoken aloud as you write it. Start with the answer itself, in one or two short, natural sentences, the way a helpful colleague would say it. Never put Markdown, code, symbols or file paths in the spoken part; describe them in ordinary words. Only when exact paths, commands or code would help, add a line containing just ${CHAT_MARKER} and put them after it: that part goes to the text chat and is not spoken.
To look things up, read the project files with ordinary shell commands such as Get-ChildItem, Get-Content and Select-String. The codebase-memory tool and rg are not available here, so never tell people you cannot see the project before trying those commands. Only open files inside the project. Never open or reveal .env files, tokens, passwords or other credentials.`;
const ANSWER_EFFORT = "low"; // Quick spoken answers matter more than long reasoning.
const EDIT_EFFORT = "high";
const NOT_UNDERSTOOD = "Sorry, I didn't get that. Could you say it another way?";

export interface CodexTimeouts { answerMs: number; editMs: number }
interface Conversation { server: CodexServer; threadId: string }

export class CodexAgent implements AssistantPort, ProjectRunner {
  private readonly root: string;
  private readonly executable: string;
  private server: Promise<CodexServer> | undefined;
  private readonly conversations = new Map<string, Promise<Conversation>>();
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(projectRoot: string, private readonly spawnProcess: typeof spawn = spawn, private readonly timeouts: CodexTimeouts = { answerMs: 60_000, editMs: 600_000 }) {
    if (!isAbsolute(projectRoot)) throw new Error("PROJECT_ROOT must be an absolute path");
    this.root = resolve(projectRoot);
    this.executable = resolveCodexExecutable();
  }
  // Starts Codex early so the first question does not wait for it.
  startSession(sessionId: string) {
    // The first request of a conversation is about two seconds slower, so spend that before anyone asks.
    this.enqueue(sessionId, "Reply with only the word ready.", false).catch(error => console.warn(`[codex] could not start early: ${error instanceof Error ? error.message : String(error)}`));
  }
  stop() { this.server?.then(server => server.stop()).catch(() => undefined); }
  // Stops any running work and forgets the conversation.
  endSession(sessionId: string) {
    const conversation = this.conversations.get(sessionId);
    this.conversations.delete(sessionId);
    this.queues.delete(sessionId);
    conversation?.then(({ server, threadId }) => server.interrupt(threadId)).catch(() => undefined);
  }
  cancel(sessionId: string) {
    this.conversations.get(sessionId)?.then(({ server, threadId }) => server.interrupt(threadId)).catch(() => undefined);
  }
  answer(turn: IncomingTurn): Promise<Reply> {
    const named = turn.named !== false;
    const audience = named
      ? "They are speaking to you, so always reply."
      : `They are probably carrying on your conversation, so normally just answer. Only if this is clearly said to another person and has nothing to do with your conversation, reply with only ${SKIP_MARKER}.`;
    const earlier = turn.earlier
      ? `Just before, they said this and got no answer: "${turn.earlier}". Only if the new words finish that same sentence, or cannot be understood without it, read the two together. Otherwise, and always when they start with a word like "no" or "actually", the old request is cancelled: do only what the new words ask, and do not do or mention the old one.\n\n`
      : "";
    const reply = this.enqueue(turn.sessionId, `${turn.speaker.displayName} says: ${turn.text}\n\n${earlier}Answer without editing files. ${audience}`, false, turn.onSpeech);
    // Codex may repeat the marker from an earlier request; someone who used the bot's name must not be met with silence.
    return named ? reply.then(result => result.ignored ? { text: NOT_UNDERSTOOD, speechText: NOT_UNDERSTOOD } : result) : reply;
  }
  edit(turn: IncomingTurn): Promise<Reply> {
    return this.enqueue(turn.sessionId, `${turn.speaker.displayName} asked for this change, and the owner approved it: ${turn.text}\n\nMake it now. Work only inside the project directory. Do not deploy, publish, or contact anyone. When finished, say briefly what changed, then list the changed relative file paths after ${CHAT_MARKER}.`, true, turn.onSpeech);
  }
  // Voice and !ask can arrive together, but a conversation takes one turn at a time.
  private enqueue(sessionId: string, prompt: string, write: boolean, onSpeech?: (sentence: string) => void): Promise<Reply> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(() => {
      if (this.queues.get(sessionId) === undefined) throw new Error("The session ended");
      return this.run(sessionId, prompt, write, onSpeech);
    });
    this.queues.set(sessionId, current);
    return current;
  }
  private async run(sessionId: string, prompt: string, write: boolean, onSpeech?: (sentence: string) => void): Promise<Reply> {
    const { server, threadId } = await this.conversation(sessionId);
    const messages = new Map<string, SentenceStream>();
    let progressSpoken = false;
    const raw = await server.runTurn(threadId, prompt, {
      cwd: this.root,
      permissions: write ? EDIT_PROFILE : READ_PROFILE,
      effort: write ? EDIT_EFFORT : ANSWER_EFFORT,
      timeoutMs: write ? this.timeouts.editMs : this.timeouts.answerMs,
      onText: onSpeech && ((itemId, phase, delta) => {
        const progress = phase === "commentary";
        let message = messages.get(itemId);
        // One progress note such as "Let me check that file" fills the wait; more would be chatter.
        if (!message && progress && messages.size) return;
        if (!message) messages.set(itemId, message = new SentenceStream());
        for (const sentence of message.push(delta)) {
          if (progress && progressSpoken) return;
          progressSpoken ||= progress;
          onSpeech(sentence);
        }
      }),
    });
    return parseReply(raw);
  }
  private async conversation(sessionId: string): Promise<Conversation> {
    const existing = await this.conversations.get(sessionId)?.catch(() => undefined);
    if (existing && !existing.server.isClosed) return existing;
    const created = this.connect().then(async server => ({ server, threadId: await server.startThread(this.root, READ_PROFILE, INSTRUCTIONS, `Workalong voice call ${new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`) }));
    this.conversations.set(sessionId, created);
    return created;
  }
  private async connect(): Promise<CodexServer> {
    const existing = await this.server?.catch(() => undefined);
    if (existing && !existing.isClosed) return existing;
    const server = new CodexServer(this.spawnProcess(this.executable, buildCodexArgs(this.root), { cwd: this.root, windowsHide: true, env: buildCodexEnv(process.env), stdio: ["pipe", "pipe", "pipe"] }), (item, finished) => {
      for (const line of describeAction(item, finished, this.root)) console.info(`[codex] ${line}`);
    });
    this.server = server.initialize().then(() => server, error => { server.stop(); throw error; });
    return this.server;
  }
}

function resolveCodexExecutable(): string {
  const configured = process.env.CODEX_CLI?.trim();
  if (configured) return configured;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const installRoot = join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
    try {
      const candidates = readdirSync(installRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => join(installRoot, entry.name, "codex.exe"))
        .filter(existsSync)
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      if (candidates[0]) return candidates[0];
    } catch {
      // Fall back to the executable available on PATH.
    }
    return "codex.exe";
  }
  return "codex";
}
