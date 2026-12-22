import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Conversation, type CallPort } from "./conversation.js";
import { TurnRouter } from "./router.js";
import type { IncomingTurn, Reply, Speaker } from "./types.js";

const sam = { id: "sam", displayName: "Sam" }, alex = { id: "alex", displayName: "Alex" };
const loud = Buffer.alloc(96 * 1000);
for (let at = 0; at < loud.length; at += 2) loud.writeInt16LE(5000, at);

// Every recording is "transcribed" as the text given to say(), and speech plays instantly unless held.
function setup(options: { hold?: boolean; approve?: () => Promise<boolean> } = {}) {
  const asked: { text: string; named?: boolean; earlier?: string }[] = [], edits: string[] = [], spoken: string[] = [], posts: string[] = [];
  let cancels = 0, running = 0, mostRunning = 0;
  const finishers: ((reply?: Partial<Reply>) => void)[] = [];
  let endPlayback: (() => void) | undefined;
  const answer = async (turn: IncomingTurn): Promise<Reply> => {
    asked.push({ text: turn.text, named: turn.named, earlier: turn.earlier });
    if (turn.text.includes("CRASH")) throw new Error("boom");
    mostRunning = Math.max(mostRunning, ++running);
    const reply = { text: `re: ${turn.text}`, speechText: `re: ${turn.text}` };
    try {
      return options.hold ? await new Promise<Reply>(resolve => finishers.push(change => resolve({ ...reply, ...change }))) : reply;
    } finally { running--; }
  };
  const router = new TurnRouter({ answer, cancel: () => { cancels++; finishers.splice(0).forEach(finish => finish()); } }, { edit: async turn => { edits.push(turn.text); return { text: "changed", speechText: "changed" }; } });
  const texts: string[] = [];
  let holdPlayback = false;
  const call: CallPort = {
    play: pcm => { spoken.push(pcm.toString()); return holdPlayback ? new Promise(resolve => { endPlayback = resolve; }) : Promise.resolve(); },
    stopPlayback: () => { endPlayback?.(); endPlayback = undefined; },
    post: async text => { posts.push(text); },
    approveEdit: options.approve ?? (async () => true),
    cancelApproval: () => {},
    otherNames: () => ["Alex"],
  };
  const conversation = new Conversation("s", router, { synthesize: async text => Buffer.from(text) }, { transcribe: async () => { const text = texts.shift()!; if (text === "BROKEN") throw new Error("whisper died"); return text; } }, call);
  const say = async (speaker: Speaker, text: string, startedAt = Date.now()) => { texts.push(text); await conversation.heard(speaker, loud, startedAt); await sleep(5); };
  return { conversation, say, asked, edits, spoken, posts, finish: async (reply?: Partial<Reply>) => { finishers.shift()?.(reply); await sleep(5); }, cancels: () => cancels, mostRunning: () => mostRunning, holdPlayback: (hold: boolean) => { holdPlayback = hold; } };
}

test("people talking to each other never reach the assistant or the chat", async () => {
  const { say, asked, spoken, posts } = setup();
  for (const [who, text] of [[sam, "Did you see the match?"], [alex, "Yeah, it was crazy."], [sam, "Fix the kitchen light."]] as const) await say(who, text);
  assert.deepEqual([asked, spoken, posts], [[], [], []]);
});

test("a named request is answered in speech and text", async () => {
  const { say, spoken, posts } = setup();
  await say(sam, "Workalong, what is a unit test?");
  assert.deepEqual(spoken, ["re: what is a unit test?"]);
  assert.deepEqual(posts, ["**Sam:** re: what is a unit test?"]);
});

test("the same person can follow up, another person cannot", async () => {
  const { say, asked } = setup();
  await say(sam, "Workalong, what is a unit test?");
  await say(sam, "Why do I need one?");
  await say(alex, "What about dinner?");
  assert.deepEqual(asked.map(a => [a.text, a.named]), [["what is a unit test?", true], ["Why do I need one?", false]]);
});

test("saying only the name gets a short reply and then listens", async () => {
  const { say, asked, spoken } = setup();
  await say(sam, "Hey Workalong.");
  assert.deepEqual(spoken, ["Yes?"]);
  await say(sam, "What is a unit test?");
  assert.equal(asked.length, 1);
});

test("a busy bot takes one more request and never runs two at once", async () => {
  const { say, asked, posts, finish, mostRunning } = setup({ hold: true });
  await say(sam, "Workalong, first?");
  await say(alex, "Workalong, second?");
  await say(alex, "Workalong, third?");
  assert.equal(asked.length, 1);
  assert.match(posts[0], /skipped \*\*Alex\*\*'s: second/);
  await finish();
  await finish();
  assert.deepEqual(asked.map(a => a.text), ["first?", "third?"]);
  assert.equal(mostRunning(), 1);
});

test("new words before the answer replace the old request, which is passed along as context", async () => {
  const { say, asked, finish, spoken } = setup({ hold: true });
  await say(sam, "Workalong, run the tests.");
  await say(sam, "Workalong, no, explain the architecture.");
  assert.deepEqual(asked.map(a => [a.text, a.earlier]), [["run the tests.", undefined], ["no, explain the architecture.", "run the tests."]]);
  await finish();
  assert.deepEqual(spoken, ["re: no, explain the architecture."]);
});

test("a pause in the middle of a request keeps both halves", async () => {
  const { say, asked } = setup({ hold: true });
  await say(sam, "Workalong, can you explain");
  await say(sam, "the session class?");
  assert.deepEqual([asked[1].text, asked[1].earlier, asked[1].named], ["the session class?", "can you explain", true]);
});

test("talking over the answer without the name is heard", async () => {
  const { say, asked, holdPlayback } = setup();
  holdPlayback(true);
  await say(sam, "Workalong, can you hear me?");
  holdPlayback(false);
  await say(sam, "Can you explain the architecture now?");
  assert.deepEqual(asked.map(a => a.text), ["can you hear me?", "Can you explain the architecture now?"]);
});

test("stop silences the bot and cancels the work", async () => {
  const { say, spoken, cancels, posts } = setup({ hold: true });
  await say(sam, "Workalong, tell me everything.");
  await say(sam, "Workalong, stop.");
  assert.equal(cancels(), 1);
  assert.deepEqual([spoken, posts], [["Okay."], []]);
});

test("a new request interrupts an answer that is being spoken", async () => {
  const { say, asked, spoken, holdPlayback } = setup();
  holdPlayback(true);
  await say(sam, "Workalong, first?");
  holdPlayback(false);
  await say(alex, "Workalong, second?");
  assert.deepEqual(asked.map(a => a.text), ["first?", "second?"]);
  assert.deepEqual(spoken, ["re: first?", "re: second?"]);
});

test("an edit runs only after approval, and questions still work while it waits", async () => {
  let approve!: (yes: boolean) => void;
  const { say, asked, edits, spoken } = setup({ approve: () => new Promise(resolve => { approve = resolve; }) });
  await say(sam, "Workalong, fix the login bug.");
  assert.deepEqual(edits, []);
  assert.match(spoken[0], /approve it in the chat/);
  await say(alex, "Workalong, what is a unit test?");
  assert.equal(asked.length, 1);
  approve(true);
  await sleep(5);
  assert.deepEqual(edits, ["fix the login bug."]);
  assert.equal(spoken.at(-1), "changed");
});

test("a declined edit changes nothing", async () => {
  const { say, edits } = setup({ approve: async () => false });
  await say(sam, "Workalong, fix the login bug.");
  assert.deepEqual(edits, []);
});

test("stop cancels an edit that is waiting, even if it is approved later", async () => {
  let approve!: (yes: boolean) => void;
  const { say, edits } = setup({ approve: () => new Promise(resolve => { approve = resolve; }) });
  await say(sam, "Workalong, fix the login bug.");
  await say(sam, "Workalong, cancel that.");
  approve(true);
  await sleep(5);
  assert.deepEqual(edits, []);
});

test("a second edit is refused while one is waiting", async () => {
  let asks = 0;
  const { say, posts } = setup({ approve: () => { asks++; return new Promise(() => {}); } });
  await say(sam, "Workalong, fix the login bug.");
  await say(alex, "Workalong, delete the tests.");
  assert.equal(asks, 1);
  assert.match(posts[0], /already have a change in progress/);
});

test("speech judged to be for someone else gets no reply", async () => {
  const { say, finish, spoken, posts } = setup({ hold: true });
  await say(sam, "Workalong, hello there bot?");
  await finish({ ignored: true });
  assert.deepEqual([spoken, posts], [[], []]);
});

test("errors are reported and the next request still works", async () => {
  const { say, asked, spoken } = setup();
  await say(sam, "BROKEN");
  await say(sam, "Workalong, CRASH?");
  assert.match(spoken[0], /something went wrong/);
  await say(sam, "Workalong, still there?");
  assert.equal(asked.length, 2);
  assert.equal(spoken[1], "re: still there?");
});

test("clicks and silence are not transcribed", async () => {
  const { conversation, asked } = setup();
  await conversation.heard(sam, loud.subarray(0, 96 * 100), Date.now());
  await conversation.heard(sam, Buffer.alloc(96 * 1000), Date.now());
  assert.equal(asked.length, 0);
});

test("nothing is said or posted after the session ends", async () => {
  const { conversation, say, finish, spoken, posts } = setup({ hold: true });
  await say(sam, "Workalong, first?");
  conversation.close();
  await finish();
  assert.deepEqual([spoken, posts], [[], []]);
});
