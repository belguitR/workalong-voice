import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
let stopping = false;
let child;
let restartDelayMs = 1000;
const stopSignal = new AbortController();

process.once("SIGINT", () => {
  stopping = true;
  stopSignal.abort();
  // Ctrl+C reaches the agent too; give it time to close its helper programs.
  setTimeout(() => child?.kill("SIGINT"), 2000).unref();
});
process.once("SIGTERM", () => {
  stopping = true;
  stopSignal.abort();
  child?.kill("SIGTERM");
});

for (;;) {
  if (stopping) break;
  const startedAt = Date.now();
  console.info("[supervisor] starting Discord voice agent");
  child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });

  const exitCode = await new Promise(resolveExit => {
    child.once("error", error => {
      console.error(`[supervisor] could not start agent: ${error.message}`);
      resolveExit(1);
    });
    child.once("exit", code => resolveExit(code ?? 1));
  });

  if (stopping) break;
  if (Date.now() - startedAt > 60_000) restartDelayMs = 1000;
  console.error(`[supervisor] agent exited (${exitCode}); restarting in ${restartDelayMs / 1000}s`);
  await sleep(restartDelayMs, undefined, { signal: stopSignal.signal }).catch(() => undefined);
  restartDelayMs = Math.min(restartDelayMs * 2, 30_000);
}
