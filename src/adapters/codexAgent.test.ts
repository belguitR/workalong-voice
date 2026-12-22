import assert from "node:assert/strict";
import type { spawn, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { CodexAgent } from "./codexAgent.js";
import { buildCodexArgs, buildCodexEnv, findSecretFiles } from "./codexProcess.js";

// Stands in for `codex app-server`. Prompts containing HANG never finish on their own.
function fakeCodex(answerMs = 5_000) {
  const launches: { args: string[]; options: SpawnOptions; child: any }[] = [];
  const received: { method: string; params: any }[] = [];
  let threads = 0, turns = 0, active = 0, mostActive = 0;
  const fakeSpawn = (_command: string, args: string[], options: SpawnOptions) => {
    const child: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    child.kill = () => { child.emit("close", null); };
    const send = (message: unknown) => child.stdout.write(`${JSON.stringify(message)}\n`);
    const finish = (threadId: string, status: string) => { active--; send({ method: "turn/completed", params: { threadId, turn: { status, error: null } } }); };
    createInterface({ input: child.stdin }).on("line", line => {
      const { id, method, params } = JSON.parse(line);
      received.push({ method, params });
      if (method === "initialize") send({ id, result: {} });
      if (method === "thread/start") send({ id, result: { thread: { id: `thread-${++threads}` } } });
      if (method === "turn/interrupt") { send({ id, result: {} }); finish(params.threadId, "interrupted"); }
      if (method === "turn/start") {
        mostActive = Math.max(mostActive, ++active);
        send({ id, result: { turn: { id: `turn-${++turns}` } } });
        if (params.input[0].text.includes("HANG")) return;
        setTimeout(() => {
          const answer = params.input[0].text.includes("SKIPME") ? "[[SKIP]]" : "The change is done. All tests pass now.\n[[CHAT]]\nsrc/main.ts";
          for (const [id, phase, text] of [["a", "commentary", "Let me check that file. Then another."], ["b", "commentary", "Still looking at it."], ["c", "final_answer", answer]]) {
            const item = { type: "agentMessage", id, phase, text };
            send({ method: "item/started", params: { threadId: params.threadId, item: { ...item, text: "" } } });
            for (const delta of text.match(/.{1,5}|\n/g) ?? []) send({ method: "item/agentMessage/delta", params: { threadId: params.threadId, itemId: id, delta } });
            send({ method: "item/completed", params: { threadId: params.threadId, item } });
          }
          finish(params.threadId, "completed");
        }, 5);
      }
    });
    launches.push({ args, options, child });
    return child;
  };
  const agent = new CodexAgent(tmpdir(), fakeSpawn as unknown as typeof spawn, { answerMs, editMs: answerMs });
  const sent = (method: string) => received.filter(message => message.method === method).map(message => message.params);
  return { agent, launches, sent, mostActive: () => mostActive };
}
const turn = (text: string, sessionId = "s") => ({ speaker: { id: "1", displayName: "Sam" }, text, sessionId, approveEdit: async () => false });

test("a session reuses one Codex process and conversation", async () => {
  const { agent, launches, sent } = fakeCodex();
  assert.equal((await agent.answer(turn("one"))).speechText, "The change is done. All tests pass now.");
  await agent.answer(turn("two"));
  assert.equal(launches.length, 1);
  assert.equal(launches[0].args[0], "app-server");
  assert.deepEqual(sent("turn/start").map(params => params.threadId), ["thread-1", "thread-1"]);
});

test("a question after an edit goes back to read-only", async () => {
  const { agent, sent } = fakeCodex();
  await agent.edit(turn("fix it"));
  await agent.answer(turn("why?"));
  assert.deepEqual(sent("turn/start").map(params => [params.permissions, params.approvalPolicy, params.effort]), [["voice-edit", "never", "high"], ["voice-read", "never", "low"]]);
});

test("different sessions do not share a conversation", async () => {
  const { agent, sent } = fakeCodex();
  await agent.answer(turn("one", "a"));
  await agent.answer(turn("two", "b"));
  assert.deepEqual(sent("turn/start").map(params => params.threadId), ["thread-1", "thread-2"]);
});

test("ending a session forgets its conversation", async () => {
  const { agent, sent } = fakeCodex();
  await agent.answer(turn("one"));
  agent.endSession("s");
  await agent.answer(turn("two"));
  assert.deepEqual(sent("turn/start").map(params => params.threadId), ["thread-1", "thread-2"]);
});

test("simultaneous requests in a session run one at a time", async () => {
  const { agent, mostActive } = fakeCodex();
  await Promise.all([agent.answer(turn("one")), agent.answer(turn("two")), agent.answer(turn("three"))]);
  assert.equal(mostActive(), 1);
});

test("a hung run is stopped and the next question still works", async () => {
  const { agent, sent } = fakeCodex(60);
  await assert.rejects(agent.answer(turn("HANG")), /took too long/);
  assert.equal(sent("turn/interrupt").length, 1);
  assert.equal((await agent.answer(turn("next"))).speechText, "The change is done. All tests pass now.");
});

test("ending a session stops its running work", async () => {
  const { agent, sent } = fakeCodex();
  const running = assert.rejects(agent.edit(turn("HANG")), /interrupted/);
  await new Promise(resolve => setTimeout(resolve, 30));
  agent.endSession("s");
  await running;
  assert.equal(sent("turn/interrupt").length, 1);
});

test("Codex is restarted after it exits", async () => {
  const { agent, launches } = fakeCodex();
  await agent.answer(turn("one"));
  launches[0].child.emit("close", 1);
  assert.equal((await agent.answer(turn("two"))).speechText, "The change is done. All tests pass now.");
  assert.equal(launches.length, 2);
});

test("the Codex process does not receive the Discord token", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "fake-token-for-test";
  try {
    const { agent, launches } = fakeCodex();
    await agent.answer(turn("one"));
    const env = launches[0].options.env;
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

test("sentences are spoken as they arrive, with one progress note and no paths", async () => {
  const { agent } = fakeCodex();
  const spoken: string[] = [];
  const reply = await agent.answer({ ...turn("one"), onSpeech: sentence => spoken.push(sentence) });
  assert.deepEqual(spoken, ["Let me check that file.", "The change is done.", "All tests pass now."]);
  assert.equal(reply.text, "The change is done. All tests pass now.\nsrc/main.ts");
});

test("Codex can decide that unnamed speech was not for the bot", async () => {
  const { agent, sent } = fakeCodex();
  const spoken: string[] = [];
  const reply = await agent.answer({ ...turn("SKIPME"), named: false, onSpeech: sentence => spoken.push(sentence) });
  assert.equal(reply.ignored, true);
  assert.ok(!spoken.some(sentence => sentence.includes("SKIP")));
  await agent.answer({ ...turn("one"), named: true });
  assert.deepEqual(sent("turn/start").map(params => params.input[0].text.includes("[[SKIP]]")), [true, false]);
});

test("cancelling stops the work but keeps the conversation", async () => {
  const { agent, sent } = fakeCodex();
  const running = assert.rejects(agent.answer(turn("HANG")), /interrupted/);
  await new Promise(resolve => setTimeout(resolve, 30));
  agent.cancel("s");
  await running;
  await agent.answer(turn("next"));
  assert.deepEqual(sent("turn/start").map(params => params.threadId), ["thread-1", "thread-1"]);
});

test("personal add-ons are off and secret files are blocked in both modes", () => {
  const args = buildCodexArgs("C:\\p", ["node_repl"], [".env"]).join(" ");
  for (const part of ["--disable plugins", "--disable apps", "--disable hooks", 'mcp_servers.node_repl={command="disabled",enabled=false}', 'default_permissions="voice-read"']) assert.ok(args.includes(part), part);
  assert.equal(args.split('".env"="deny"').length - 1, 2);
});

test("finds .env files but leaves the example readable", () => {
  const root = mkdtempSync(join(tmpdir(), "voice-env-"));
  try {
    for (const name of [".env", ".env.local", ".env.example", "main.ts"]) writeFileSync(join(root, name), "");
    assert.deepEqual(findSecretFiles(root).sort(), [".env", ".env.local"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("permissions are only restated when they change", async () => {
  const { agent, sent } = fakeCodex();
  await agent.answer(turn("one"));
  await agent.edit(turn("fix it"));
  await agent.answer(turn("two"));
  await agent.answer(turn("three"));
  assert.equal(sent("thread/start")[0].permissions, "voice-read");
  assert.deepEqual(sent("turn/start").map(params => params.permissions), [undefined, "voice-edit", "voice-read", undefined]);
});

test("a request that used the bot's name always gets a reply", async () => {
  const { agent } = fakeCodex();
  const reply = await agent.answer({ ...turn("SKIPME"), named: true });
  assert.ok(!reply.ignored);
  assert.match(reply.speechText, /say it another way/);
});
