import assert from "node:assert/strict";
import { test } from "node:test";
import { Attention, FOLLOW_UP_MS } from "./attention.js";

const decide = (text: string) => new Attention().decide("sam", text, 0);

const asked: [string, string][] = [
  ["Workalong, what does the router do?", "what does the router do?"],
  ["Hey Workalong, fix the login bug.", "fix the login bug."],
  ["Workalon, please rename the file.", "please rename the file."],
  ["Hey work along. Fix the login bug.", "Fix the login bug."],
  ["Work alone, what does the router do?", "what does the router do?"],
  ["Hey Workalong what is a unit test?", "what is a unit test?"],
  ["Workalong can you explain the session class?", "can you explain the session class?"],
  ["What do you think, Workalong?", "What do you think?"],
  ["So, Workalong, why is it slow?", "why is it slow?"],
  ["I'm not sure. Hey Workalong, why is it slow?", "I'm not sure, why is it slow?"],
];
for (const [text, request] of asked) test(`meant for the bot: ${text}`, () => assert.deepEqual(decide(text), { kind: "ask", text: request, named: true }));

for (const text of [
  "What time should we meet for dinner?",
  "Fix the login bug.",
  "I think Workalong is broken again.",
  "Workalong is really slow today.",
  "Workalong's voice sounds weird.",
  "I like to work alone in the evening.",
  "Can we work along the river tomorrow?",
  "Work alone if you want.",
  "Did you restart Workalong yesterday?",
  "Stop.",
  "Thanks, Workalong.",
  "",
  "...",
]) test(`not meant for the bot: ${text || "(empty)"}`, () => assert.equal(decide(text).kind, "ignore"));

for (const text of ["Hey Workalong.", "Workalong?", "Hey, work alone."]) test(`only the name: ${text}`, () => assert.equal(decide(text).kind, "wake"));
for (const text of ["Workalong, stop.", "Okay Workalong, never mind.", "Stop, Workalong!"]) test(`stop: ${text}`, () => assert.equal(decide(text).kind, "stop"));

function answered(question = false) {
  const attention = new Attention();
  attention.expect("sam", 10_000, question);
  return attention;
}

test("the person just answered can carry on without the name", () => {
  assert.deepEqual(answered().decide("sam", "And why is that?", 12_000), { kind: "ask", text: "And why is that?", named: false });
});
test("carrying on only works for a few seconds", () => {
  assert.equal(answered().decide("sam", "And why is that?", 10_000 + FOLLOW_UP_MS + 1).kind, "ignore");
});
test("the person being answered can talk over the answer", () => {
  const attention = new Attention();
  attention.answering("sam", 5_000);
  assert.equal(attention.decide("sam", "Can you explain the architecture now?", 6_000).kind, "ask");
  attention.expect("sam", 10_000);
  assert.equal(attention.decide("sam", "Can you explain the architecture now?", 9_000).kind, "ask");
});
test("the bot's own voice heard back is not a request", () => {
  const attention = answered();
  attention.said("Unit tests check one small piece of code on its own.");
  assert.equal(attention.decide("sam", "check one small piece of code", 11_000).kind, "ignore");
  assert.equal(attention.decide("sam", "Which piece of code should I test first?", 11_000).kind, "ask");
});
test("other people need the name, and their talking ends the follow-up", () => {
  const attention = answered();
  assert.equal(attention.decide("alex", "What about lunch?", 11_000).kind, "ignore");
  assert.equal(attention.decide("sam", "Pizza sounds good.", 12_000).kind, "ignore");
});
test("a follow-up aimed at another person is ignored", () => {
  assert.equal(answered().decide("sam", "Alex, what do you think?", 11_000, ["Alex Smith"]).kind, "ignore");
  assert.equal(answered().decide("sam", "What do you think, Alex?", 11_000, ["Alex Smith"]).kind, "ignore");
});
test("thanks and okay need no answer, but yes answers a question", () => {
  assert.equal(answered().decide("sam", "Okay, thank you.", 11_000).kind, "ignore");
  assert.equal(answered(false).decide("sam", "Yes.", 11_000).kind, "ignore");
  assert.equal(answered(true).decide("sam", "Yes.", 11_000).kind, "ask");
});
test("the person being answered can say stop without the name, others cannot", () => {
  assert.equal(new Attention().decide("sam", "Stop.", 0, [], "sam").kind, "stop");
  assert.equal(new Attention().decide("alex", "Stop.", 0, [], "sam").kind, "ignore");
});
