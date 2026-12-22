import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

type Waiter = { resolve: (result: any) => void; reject: (error: Error) => void };
// One thing Codex does while working, such as running a command or changing a file.
export type OnAction = (item: any, finished: boolean) => void;
type OnText = (itemId: string, phase: string | null, delta: string) => void;
type Turn = Waiter & { text: string; id?: string; interrupted?: boolean; onText?: OnText; phases: Map<string, string | null> };
export type TurnOptions = { cwd: string; permissions: string; effort: string; timeoutMs: number; onText?: OnText };

const REQUEST_TIMEOUT_MS = 20_000;
const INTERRUPT_GRACE_MS = 5_000;

// Talks to one long-running `codex app-server` process over JSON lines, which
// avoids starting Codex again for every question.
export class CodexServer {
  private nextId = 0;
  private closed: Error | undefined;
  private readonly requests = new Map<number, Waiter>();
  private readonly turns = new Map<string, Turn>();
  // The permissions each thread is known to have now.
  private readonly permissions = new Map<string, string>();
  private stderr = "";

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly onAction: OnAction = () => undefined) {
    createInterface({ input: child.stdout }).on("line", line => this.receive(line));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-2000); });
    child.stdin.on("error", error => this.close(error));
    child.on("error", error => this.close(error));
    child.on("close", code => this.close(new Error(this.stderr.trim() || `Codex exited ${code}`)));
  }

  get isClosed() { return this.closed !== undefined; }

  async initialize() {
    await this.request("initialize", { clientInfo: { name: "workalong-voice", title: null, version: "0.1.0" }, capabilities: { experimentalApi: true, requestAttestation: false } });
    this.send({ method: "initialized" });
  }

  async startThread(cwd: string, permissions: string, developerInstructions: string, name: string): Promise<string> {
    const { thread } = await this.request("thread/start", { cwd, developerInstructions, permissions, approvalPolicy: "never" });
    this.permissions.set(thread.id, permissions);
    // Saved like any other chat, so it can be opened in the Codex app. The name is only a label.
    this.request("thread/name/set", { threadId: thread.id, name }).catch(() => undefined);
    return thread.id;
  }

  // Codex accepts one turn per thread at a time; callers must not overlap them.
  async runTurn(threadId: string, prompt: string, options: TurnOptions): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const finished = new Promise<string>((resolve, reject) => this.turns.set(threadId, { text: "", phases: new Map(), onText: options.onText, resolve, reject }));
    finished.catch(() => undefined); // Also reported through the race below.
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error("Codex took too long, so I stopped it")); this.interrupt(threadId); }, options.timeoutMs);
    });
    // Codex keeps a thread's permissions until told otherwise, and restating them costs
    // about two seconds. They are sent on every change, so an approved edit never leaves
    // later questions with write access, and again whenever the last change is unconfirmed.
    const changed = this.permissions.get(threadId) !== options.permissions;
    if (changed) this.permissions.delete(threadId);
    const run = async () => {
      const { turn } = await this.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        cwd: options.cwd,
        approvalPolicy: "never",
        ...(changed ? { permissions: options.permissions } : {}),
        effort: options.effort,
      });
      this.permissions.set(threadId, options.permissions);
      const active = this.turns.get(threadId);
      if (active) {
        active.id = turn.id;
        if (active.interrupted) this.sendInterrupt(threadId, turn.id);
      }
      return finished;
    };
    try {
      return await Promise.race([run(), timedOut]);
    } catch (error) {
      if (!this.turns.get(threadId)?.id) this.turns.delete(threadId);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // Asks Codex to stop. If it does not, ends the process so nothing keeps running unseen.
  interrupt(threadId: string) {
    const turn = this.turns.get(threadId);
    if (!turn || turn.interrupted || this.closed) return;
    turn.interrupted = true;
    const force = setTimeout(() => { if (this.turns.get(threadId) === turn) this.stop(); }, INTERRUPT_GRACE_MS);
    force.unref();
    // Without an id the turn is still starting; it is interrupted as soon as it has one.
    if (turn.id) this.sendInterrupt(threadId, turn.id);
  }

  private sendInterrupt(threadId: string, turnId: string) {
    this.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
  }

  stop() { this.child.kill(); this.close(new Error("Codex was stopped")); }

  private request(method: string, params: unknown): Promise<any> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.requests.delete(id); reject(new Error(`Codex did not answer ${method}`)); }, REQUEST_TIMEOUT_MS);
      this.requests.set(id, {
        resolve: result => { clearTimeout(timer); resolve(result); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.send({ id, method, params });
    });
  }

  private send(message: unknown) { this.child.stdin.write(`${JSON.stringify(message)}\n`); }

  private receive(line: string) {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id !== undefined) {
      // Codex is asking for permission or input; nobody here can grant it.
      this.send({ id: message.id, error: { code: -32601, message: "Not supported by the voice bot" } });
      return;
    }
    if (message.id !== undefined) {
      const waiter = this.requests.get(message.id);
      this.requests.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result);
      return;
    }
    const turn = this.turns.get(message.params?.threadId);
    if (!turn) return;
    if (message.method === "item/started" || message.method === "item/completed") this.onAction(message.params.item, message.method === "item/completed");
    if (message.method === "item/started" && message.params.item.type === "agentMessage") turn.phases.set(message.params.item.id, message.params.item.phase ?? null);
    if (message.method === "item/agentMessage/delta" && !turn.interrupted) turn.onText?.(message.params.itemId, turn.phases.get(message.params.itemId) ?? null, message.params.delta);
    // The last message is the answer; earlier ones are progress notes.
    if (message.method === "item/completed" && message.params.item.type === "agentMessage") {
      const { id, text, phase } = message.params.item;
      turn.text = text;
      if (!turn.interrupted) turn.onText?.(id, phase ?? null, "\n"); // Ends its last sentence.
    }
    if (message.method === "turn/completed") {
      this.turns.delete(message.params.threadId);
      const { status, error } = message.params.turn;
      if (status === "completed") turn.resolve(turn.text.trim());
      else turn.reject(new Error(error?.message ?? `Codex turn ${status}`));
    }
  }

  private close(error: Error) {
    if (this.closed) return;
    this.closed = error;
    for (const waiter of [...this.requests.values(), ...this.turns.values()]) waiter.reject(error);
    this.requests.clear();
    this.turns.clear();
  }
}
