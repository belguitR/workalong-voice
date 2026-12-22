import { relative } from "node:path";

const MAX_LINES = 12;

// Turns one Codex action into readable log lines, so people can follow what it does.
export function describeAction(item: any, finished: boolean, root: string): string[] {
  if (item.type === "commandExecution") {
    if (!finished) return [`> ${shortCommand(item.command)}`];
    const seconds = item.durationMs ? ` in ${(item.durationMs / 1000).toFixed(1)}s` : "";
    return [...clip(item.aggregatedOutput ?? ""), item.exitCode === 0 ? `  done${seconds}` : `  failed (exit ${item.exitCode ?? "unknown"})${seconds}`];
  }
  if (item.type === "fileChange" && finished) {
    return (item.changes ?? []).flatMap((change: any) => {
      const verb = { add: "created", delete: "deleted", update: "changed" }[change.kind?.type as string] ?? "changed";
      const path = relative(root, change.path) || change.path;
      return [item.status === "completed" ? `${verb} ${path}` : `could not change ${path} (${item.status})`, ...clip(change.diff ?? "")];
    });
  }
  if (item.type === "webSearch" && finished) return [`searched the web: ${item.query ?? ""}`];
  if (item.type === "agentMessage" && finished && item.phase === "commentary") return [`says: ${item.text.replace(/\s+/g, " ")}`];
  return [];
}

function shortCommand(command: string): string {
  // Codex wraps commands as: "...\powershell.exe" -NoProfile -Command '...'
  const inner = /(?:powershell|pwsh|cmd)(?:\.exe)?["']?\s+.*?(?:-Command|\/c)\s+([\s\S]+)$/i.exec(command)?.[1] ?? command;
  return inner.replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/\s+/g, " ").slice(0, 300);
}

function clip(text: string): string[] {
  const lines = text.replace(/\r/g, "").split("\n").filter(line => line.trim());
  const shown = lines.slice(0, MAX_LINES).map(line => `  | ${line.slice(0, 160)}`);
  return lines.length > MAX_LINES ? [...shown, `  | ... ${lines.length - MAX_LINES} more lines`] : shown;
}
