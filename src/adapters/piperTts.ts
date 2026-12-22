import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpeechPort } from "../core/types.js";

export class PiperTts implements SpeechPort {
  constructor(private readonly executable: string, private readonly model: string) {}
  async synthesize(text: string): Promise<Buffer> {
    const safeText = sanitizeForSpeech(text);
    if (safeText.replacedSurrogates > 0) {
      console.warn(`[tts] Replaced ${safeText.replacedSurrogates} invalid Unicode surrogate(s) before Piper.`);
    }
    const dir = await mkdtemp(join(tmpdir(), "voice-cowork-piper-"));
    const wavPath = join(dir, "reply.wav");
    try {
      await new Promise<void>((resolveDone, reject) => {
        const child = spawn(this.executable, ["--model", this.model, "--output_file", wavPath], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
        let err = ""; child.stderr.setEncoding("utf8").on("data", chunk => err += chunk);
        child.on("error", reject); child.on("close", code => code === 0 ? resolveDone() : reject(new Error(err || `Piper exited ${code}`)));
        child.stdin.end(safeText.text);
      });
      return wavToDiscordPcm(await readFile(wavPath));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

function sanitizeForSpeech(text: string): { text: string; replacedSurrogates: number } {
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
    .replace(/\//g, " slash ")
    .replace(/\\/g, " backslash ")
    .replace(/\(/g, ", open parenthesis, ")
    .replace(/\)/g, ", close parenthesis, ")
    .replace(/\{/g, ", open brace, ")
    .replace(/\}/g, ", close brace, ")
    .replace(/\[/g, ", open bracket, ")
    .replace(/\]/g, ", close bracket, ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*;\s*/g, ". ")
    .replace(/\s*:\s*/g, ", ")
    .replace(/\s*[|]\s*/g, ", ")
    .replace(/\s*&\s*/g, " and ")
    .replace(/\s*\+\s*/g, " plus ")
    .replace(/[<>=$%^~]/g, " ")
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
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
