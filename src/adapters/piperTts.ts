import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { SpeechPort } from "../core/types.js";

const TIMEOUT_MS = 20_000;
type Waiter = { resolve: (wavPath: string) => void; reject: (error: Error) => void };
type Running = { child: ChildProcessWithoutNullStreams; waiting: Waiter[] };

// Keeps one Piper process running: it writes a WAV file for every line of text it
// receives, so the voice is loaded once instead of for every sentence.
export class PiperTts implements SpeechPort {
  private running: Running | undefined;
  constructor(private readonly executable: string, private readonly model: string) {}

  async start() { await this.synthesize("Ready."); }

  stop() { this.running?.child.kill(); }

  async synthesize(text: string): Promise<Buffer> {
    const safeText = sanitizeForSpeech(text);
    if (safeText.replacedSurrogates > 0) {
      console.warn(`[tts] Replaced ${safeText.replacedSurrogates} invalid Unicode surrogate(s) before Piper.`);
    }
    const running = this.running ??= this.launch();
    let timer: NodeJS.Timeout | undefined;
    try {
      const wavPath = await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => { reject(new Error("Piper took too long")); running.child.kill(); }, TIMEOUT_MS);
        running.waiting.push({ resolve, reject });
        running.child.stdin.write(`${safeText.text}\n`);
      });
      const wav = await readFile(wavPath);
      void rm(wavPath, { force: true }).catch(() => undefined);
      return wavToDiscordPcm(wav);
    } finally { clearTimeout(timer); }
  }

  private launch(): Running {
    const directory = mkdtempSync(join(tmpdir(), "workalong-piper-"));
    const child = spawn(this.executable, ["--model", this.model, "--output-dir", directory], { windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" } });
    const running: Running = { child, waiting: [] };
    let lastError = "";
    child.stdout.resume();
    createInterface({ input: child.stderr }).on("line", line => {
      const written = /Wrote (.+\.wav)\s*$/.exec(line);
      if (written) running.waiting.shift()?.resolve(written[1]);
      else if (line.trim()) lastError = line.trim();
    });
    const failed = (error: Error) => {
      if (this.running === running) this.running = undefined;
      for (const waiter of running.waiting.splice(0)) waiter.reject(error);
    };
    const cleanUp = () => { try { rmSync(directory, { recursive: true, force: true }); } catch { /* Only temporary audio. */ } };
    child.stdin.on("error", failed);
    child.once("error", failed);
    child.once("close", code => { failed(new Error(lastError || `Piper exited ${code}`)); cleanUp(); process.off("exit", onExit); });
    const onExit = () => { child.kill(); cleanUp(); };
    process.once("exit", onExit);
    return running;
  }
}

export function sanitizeForSpeech(text: string): { text: string; replacedSurrogates: number } {
  let replacedSurrogates = 0;
  let safeText = "";
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      safeText += " ";
      replacedSurrogates++;
    } else {
      safeText += character;
    }
  }
  safeText = safeText
    .replace(/^```[^\r\n]*[\r\n]?/gm, "")
    .replace(/```/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
    .replace(/\bhttps?:\/\/\S+/gi, "the link")
    .replace(/\/(join|leave|mute|status)\b/gi, "$1 command")
    .replace(/(?:\b[a-z]:)?[\\/]?(?:[\w.-]+[\\/])+[\w-]*\.[a-z]\w{0,4}\b|(?:\b[a-z]:)?(?:[\w.-]+[\\/]){2,}[\w.-]+\b/gi, "the source file")
    .replace(/[\\/]/g, " or ")
    .replace(/[(){}\[\]]/g, " ")
    .replace(/\s*,(?!\d)\s*/g, ", ")
    .replace(/\s*;\s*/g, ". ")
    .replace(/\s*:(?!\d)\s*/g, ". ")
    .replace(/\s*[|]\s*/g, ", ")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s*\+\s*/g, " plus ")
    .replace(/(\d)\s*%/g, "$1 percent")
    .replace(/[<>=$%^~]/g, " ")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/([.!?])(?:\s*\.)+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return { text: safeText || "I couldn't make a spoken reply.", replacedSurrogates };
}

function wavToDiscordPcm(wav: Buffer): Buffer {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("Piper did not produce a WAV file");
  let rate = 22050, channels = 1, bits = 16, dataOffset = -1, dataSize = 0;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("ascii", at, at + 4), size = wav.readUInt32LE(at + 4), body = at + 8;
    if (id === "fmt ") { channels = wav.readUInt16LE(body + 2); rate = wav.readUInt32LE(body + 4); bits = wav.readUInt16LE(body + 14); }
    if (id === "data") { dataOffset = body; dataSize = size; break; }
    at = body + size + (size & 1);
  }
  if (dataOffset < 0 || bits !== 16 || channels < 1) throw new Error("Unsupported Piper WAV format; expected 16-bit PCM");
  const frames = Math.floor(dataSize / (2 * channels)), outFrames = Math.floor(frames * 48000 / rate), out = Buffer.alloc(outFrames * 4);
  const sample = (frame: number) => {
    let total = 0; for (let channel = 0; channel < channels; channel++) total += wav.readInt16LE(dataOffset + (frame * channels + channel) * 2);
    return total / channels;
  };
  for (let n = 0; n < outFrames; n++) {
    const source = n * rate / 48000, left = Math.min(frames - 1, Math.floor(source)), right = Math.min(frames - 1, left + 1), mix = source - left;
    const value = Math.max(-32768, Math.min(32767, Math.round(sample(left) * (1 - mix) + sample(right) * mix)));
    out.writeInt16LE(value, n * 4); out.writeInt16LE(value, n * 4 + 2);
  }
  return out;
}
