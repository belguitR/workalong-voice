import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TranscriberPort } from "../core/types.js";

// Teaches Whisper the bot's name, which it otherwise hears as "work alone". Keep it to the
// name and greetings: Whisper can repeat whatever is written here, and an example request would then be obeyed.
const HINT = "Hey Workalong, hello. Okay Workalong, thanks.";
const GUARD = fileURLToPath(new URL("../../scripts/run-with-parent.mjs", import.meta.url));
const START_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 20_000;
const SURE = -0.2; // Average log probability; clear speech scores closer to 0.

// Keeps whisper.cpp's own server running, on the local PC only, so the model is loaded once.
export class LocalWhisperTranscriber implements TranscriberPort {
  private readonly executable: string;
  private server: Promise<{ child: ChildProcess; url: string }> | undefined;
  constructor(cliPath: string, private readonly model: string) {
    this.executable = join(dirname(cliPath), process.platform === "win32" ? "whisper-server.exe" : "whisper-server");
    for (const file of [this.executable, model]) if (!existsSync(file)) throw new Error(`Missing ${file}; check WHISPER_CLI and WHISPER_MODEL.`);
  }

  async start() { await this.connect(); }

  stop() {
    this.server?.then(({ child }) => child.stdin?.end()).catch(() => undefined);
    this.server = undefined;
  }

  async transcribe(pcm: Buffer): Promise<string> {
    const pcm16k = downsample48kTo16k(pcm);
    const wav = Buffer.concat([wavHeader(pcm16k.length), pcm16k]);
    const { url } = await this.connect();
    try {
      const heard = await this.recognize(url, wav, HINT);
      if (heard.confidence >= SURE) return cleanTranscript(heard.text);
      // With the hint, noise or unclear speech can come out as the bot's name. Listening
      // again without it shows what was really said.
      const plain = await this.recognize(url, wav);
      return isNoise(plain.text) ? "" : pickTranscript(cleanTranscript(heard.text), cleanTranscript(plain.text));
    } catch (error) {
      this.stop(); // Starts fresh next time, in case the server is stuck.
      throw error;
    }
  }

  private async recognize(url: string, wav: Buffer, hint?: string): Promise<{ text: string; confidence: number }> {
    const form = new FormData();
    form.set("file", new Blob([wav as Uint8Array<ArrayBuffer>]), "turn.wav");
    if (hint) form.set("prompt", hint);
    form.set("response_format", "verbose_json");
    const response = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const result = await response.json() as { text?: string; error?: string; segments?: { avg_logprob?: number }[] };
    if (!response.ok || typeof result.text !== "string") throw new Error(result.error ?? `whisper-server returned ${response.status}`);
    return { text: result.text, confidence: Math.min(0, ...(result.segments ?? []).map(segment => segment.avg_logprob ?? 0)) };
  }

  private connect() {
    if (this.server) return this.server;
    const server = this.launch();
    this.server = server;
    const forget = () => { if (this.server === server) this.server = undefined; };
    server.then(({ child }) => {
      if (child.exitCode !== null) forget();
      child.once("exit", forget);
    }, forget);
    return server;
  }

  private async launch() {
    const port = await freePort();
    const child = spawn(process.execPath, [GUARD, this.executable, "-m", this.model, "--host", "127.0.0.1", "--port", String(port), "-t", "6", "-sns", "-nf", "-nlp"], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
    child.stdin.on("error", () => undefined);
    let failure: Error | undefined;
    child.once("error", error => { failure = error; });
    child.once("exit", code => { failure ??= new Error(`whisper-server exited ${code}`); });
    const url = `http://127.0.0.1:${port}`;
    for (const deadline = Date.now() + START_TIMEOUT_MS; Date.now() < deadline;) {
      if (failure) throw failure;
      try { await fetch(url, { signal: AbortSignal.timeout(1_000) }); return { child, url: `${url}/inference` }; } catch { await sleep(100); }
    }
    child.stdin.end();
    throw new Error("whisper-server did not start in time");
  }
}

// What Whisper writes when nobody is speaking.
export function isNoise(text: string): boolean {
  return /^\W*(?:(?:thank you|thanks for watching|you|bye)\W*)?$/i.test(cleanTranscript(text));
}

// Keeps the hinted version, which spells the name right, only if the plain one agrees with its words.
export function pickTranscript(hinted: string, plain: string): string {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const said = new Set(words(plain));
  const claimed = words(hinted).filter(word => !/^(?:hey|workalong?)$/.test(word));
  const agrees = claimed.length ? claimed.filter(word => said.has(word)).length / claimed.length >= 0.6 : said.size <= 4;
  return agrees ? hinted : plain;
}

// Drops sound labels such as "[BLANK_AUDIO]".
export function cleanTranscript(text: string): string {
  return text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

function wavHeader(dataLength: number) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + dataLength, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(dataLength, 40); return h;
}

function downsample48kTo16k(pcm: Buffer): Buffer {
  const inputSamples = Math.floor(pcm.length / 2);
  const outputSamples = Math.floor(inputSamples / 3);
  const output = Buffer.alloc(outputSamples * 2);
  for (let out = 0; out < outputSamples; out++) {
    const at = out * 3 * 2;
    const average = Math.round((pcm.readInt16LE(at) + pcm.readInt16LE(at + 2) + pcm.readInt16LE(at + 4)) / 3);
    output.writeInt16LE(average, out * 2);
  }
  return output;
}
