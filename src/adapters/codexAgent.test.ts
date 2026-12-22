import assert from "node:assert/strict";
import type { spawn, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { CodexAgent, parseAssistantOutput } from "./codexAgent.js";
import { buildCodexEnv } from "./codexProcess.js";

// Records how Codex would be launched without running it.
function fakeCodex() {
  const calls: { args: string[]; options: SpawnOptions }[] = [];
  const fakeSpawn = (_command: string, args: string[], options: SpawnOptions) => {
    calls.push({ args, options });
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    child.stdin.resume().on("end", () => child.emit("close", 0));
    return child;
  };
  return { agent: new CodexAgent(tmpdir(), fakeSpawn as unknown as typeof spawn), calls };
}

test("automatic edits pass Codex's non-interactive flag as a global option", async () => {
  const { agent, calls } = fakeCodex();
  await agent.edit("fix it");
  assert.deepEqual(calls[0].args, ["--ask-for-approval", "never", "exec", "--sandbox", "workspace-write", "-"]);
});

test("questions run in the read-only sandbox", async () => {
  const { agent, calls } = fakeCodex();
  await agent.answer({ speaker: { id: "1", displayName: "Sam" }, text: "Why?", sessionId: "s" });
  assert.deepEqual(calls[0].args, ["exec", "--sandbox", "read-only", "-"]);
});

test("keeps Discord text separate from the natural spoken summary", () => {
  assert.deepEqual(parseAssistantOutput("[[TEXT]]\nUpdated `src/voice.ts` and `join()`.\n[[SPEECH]]\nI updated the voice adapter and the join command."), {
    text: "Updated `src/voice.ts` and `join()`.",
    speechText: "I updated the voice adapter and the join command.",
  });
});

test("falls back safely when Codex omits the speech markers", () => {
  assert.deepEqual(parseAssistantOutput("A plain response."), { text: "A plain response.", speechText: "A plain response." });
});

test("the Codex process does not receive the Discord token", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "fake-token-for-test";
  try {
    const { agent, calls } = fakeCodex();
    await agent.edit("fix it");
    const env = calls[0].options.env;
    assert.ok(env, "env must be set explicitly, otherwise the child inherits everything");
    assert.ok(!Object.values(env).includes("fake-token-for-test"));
  } finally {
    if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = previous;
  }
});

test("only allowlisted variables are passed, whatever their case", () => {
  const needed = { Path: "bin", SystemRoot: "C:\\Windows", USERPROFILE: "home", CODEX_HOME: "codex", https_proxy: "proxy" };
  const secret = { DISCORD_BOT_TOKEN: "x", OPENAI_API_KEY: "x", GITHUB_TOKEN: "x", SOME_FUTURE_SECRET: "x" };
  assert.deepEqual(buildCodexEnv({ ...needed, ...secret }), needed);
});
