import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriberPort } from "../core/types.js";

export class LocalWhisperTranscriber implements TranscriberPort {
  constructor(private readonly executable: string, private readonly model: string) {}
  async transcribe(pcm: Buffer): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "voice-cowork-"));
    const wav = join(dir, "turn.wav");
    try {
      const pcm16k = downsample48kTo16k(pcm);
      await writeFile(wav, Buffer.concat([wavHeader(pcm16k.length), pcm16k]));
      return await new Promise<string>((resolveText, reject) => {
          const child = spawn(this.executable, ["-m", this.model, "-f", wav, "-nt", "-np"], { windowsHide: true });
        let out = "", err = "";
        child.stdout.setEncoding("utf8").on("data", chunk => out += chunk);
        child.stderr.setEncoding("utf8").on("data", chunk => err += chunk);
        child.on("error", reject);
        child.on("close", code => code === 0 ? resolveText(out.trim()) : reject(new Error(err || `whisper-cli exited ${code}`)));
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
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
