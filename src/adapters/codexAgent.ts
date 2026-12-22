import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { buildCodexArgs, buildCodexEnv } from "./codexProcess.js";
import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "../core/types.js";

export class CodexAgent implements AssistantPort, ProjectRunner {
  private readonly root: string;
  private readonly executable: string;
  constructor(projectRoot: string, private readonly spawnProcess: typeof spawn = spawn) {
    if (!isAbsolute(projectRoot)) throw new Error("PROJECT_ROOT must be an absolute path");
    this.root = resolve(projectRoot);
    this.executable = resolveCodexExecutable();
  }
  answer(turn: IncomingTurn): Promise<Reply> {
      return this.run(`Answer ${turn.speaker.displayName}'s question. Do not edit files. Return exactly two sections using these literal markers:\n[[TEXT]]\nA clear answer of at most two short sentences for Discord text.\n[[SPEECH]]\nA natural spoken version of the answer, at most two short sentences. Do not read code, file paths, punctuation, or symbols aloud; describe technical details in ordinary words.\nQuestion: ${turn.text}`, false);
  }
  edit(prompt: string): Promise<Reply> {
      return this.run(`Make this requested code change in this project: ${prompt}. Work only inside the project directory. Do not deploy, publish, or contact anyone. Return exactly two sections using these literal markers:\n[[TEXT]]\nA concise Discord summary of at most two short sentences, followed by changed relative file paths.\n[[SPEECH]]\nA natural spoken summary of at most two short sentences. Do not read code, file paths, punctuation, or symbols aloud; describe the change in ordinary words.`, true);
  }
  private async run(prompt: string, write: boolean): Promise<Reply> {
    const output = await new Promise<string>((resolveText, reject) => {
        const child = this.spawnProcess(this.executable, buildCodexArgs(write), { cwd: this.root, windowsHide: true, env: buildCodexEnv(process.env), stdio: ["pipe", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.setEncoding("utf8").on("data", chunk => out += chunk);
      child.stderr.setEncoding("utf8").on("data", chunk => err += chunk);
      child.on("error", reject);
      child.on("close", code => code === 0 ? resolveText(out.trim()) : reject(new Error(err || `Codex exited ${code}`)));
      child.stdin.end(prompt);
    });
    const changedFiles = write ? output.split(/\r?\n/).map(x => x.trim()).filter(x => {
      const path = resolve(this.root, x); const rel = relative(this.root, path);
      return rel && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    }) : undefined;
    const parsed = parseAssistantOutput(output);
    return { text: parsed.text, speechText: parsed.speechText, changedFiles };
  }
}

export function parseAssistantOutput(output: string): Pick<Reply, "text" | "speechText"> {
  const match = /^\[\[TEXT\]\]\s*([\s\S]*?)\s*^\[\[SPEECH\]\]\s*([\s\S]*)$/m.exec(output.trim());
  if (!match) {
    const fallback = output.trim() || "Codex completed without a text summary.";
    return { text: fallback, speechText: fallback };
  }
  return {
    text: match[1].trim() || "Codex completed without a text summary.",
    speechText: match[2].trim() || match[1].trim() || "Codex completed without a text summary.",
  };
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
