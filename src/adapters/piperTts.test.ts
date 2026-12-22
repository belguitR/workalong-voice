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
