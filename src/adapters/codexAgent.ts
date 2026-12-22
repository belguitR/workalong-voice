import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "../core/types.js";

export class CodexAgent implements AssistantPort, ProjectRunner {
  private readonly root: string;
  private readonly executable: string;
  constructor(projectRoot: string) {
    if (!isAbsolute(projectRoot)) throw new Error("PROJECT_ROOT must be an absolute path");
    this.root = resolve(projectRoot);
    this.executable = resolveCodexExecutable();
  }
  answer(turn: IncomingTurn): Promise<Reply> {
      return this.run(`Answer ${turn.speaker.displayName}'s question in at most two short sentences, suitable for speaking aloud. Do not edit files. Question: ${turn.text}`, false);
  }
  edit(prompt: string): Promise<Reply> {
      return this.run(`Make this requested code change in this project: ${prompt}. Work only inside the project directory. Do not deploy, publish, or contact anyone. Return a concise summary of at most two short sentences and changed relative file paths.`, true);
  }
  private async run(prompt: string, write: boolean): Promise<Reply> {
    const args = ["exec", "--sandbox", write ? "workspace-write" : "read-only"];
    if (write) args.push("--ask-for-approval", "never");
    args.push("-");
    const output = await new Promise<string>((resolveText, reject) => {
        const child = spawn(this.executable, args, { cwd: this.root, windowsHide: true, env: { ...process.env, OPENAI_API_KEY: "" }, stdio: ["pipe", "pipe", "pipe"] });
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
    return { text: output || "Codex completed without a text summary.", speechText: output || "Codex completed without a text summary.", changedFiles };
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
