import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const tsxCli = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
let stopping = false;
let child;
let restartDelayMs = 1000;
const stopSignal = new AbortController();

process.once("SIGINT", () => {
  stopping = true;
  stopSignal.abort();
  child?.kill("SIGINT");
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
  child = spawn(process.execPath, [tsxCli, "src/main.ts"], {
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
