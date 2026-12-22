import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeForSpeech } from "./piperTts.js";

test("speaks Discord commands and source paths naturally", () => {
  const result = sanitizeForSpeech("Use /join, then check src/adapters/voice.ts.");
  assert.equal(result.text, "Use join command, then check the source file.");
});

test("does not spell out grouping punctuation", () => {
  const result = sanitizeForSpeech("Call updateStatus(userId, channelId). {done}");
  assert.equal(result.text, "Call updateStatus userId, channelId. done");
});

test("replaces invalid surrogate input before Piper", () => {
  const result = sanitizeForSpeech(`hello ${String.fromCharCode(0xd800)} team`);
  assert.equal(result.replacedSurrogates, 1);
  assert.equal(result.text, "hello team");
});

test("keeps words, numbers, times and links understandable", () => {
  const spoken = (text: string) => sanitizeForSpeech(text).text;
  assert.equal(spoken("Use read/write and/or both."), "Use read or write and or or both.");
  assert.equal(spoken("It took 1,200 ms at 10:30, 95% done."), "It took 1,200 ms at 10:30, 95 percent done.");
  assert.equal(spoken("See https://example.com/a/b for more."), "See the link for more.");
  assert.equal(spoken("Open C:\\work\\app\\main.ts now."), "Open the source file now.");
});
