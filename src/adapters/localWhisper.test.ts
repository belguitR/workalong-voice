import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTranscript, isNoise, pickTranscript } from "./localWhisper.js";

test("sound labels are not treated as speech", () => {
  for (const text of ["[BLANK_AUDIO]", "(music playing)"]) assert.equal(cleanTranscript(text), "");
});
test("real speech is kept", () => {
  assert.equal(cleanTranscript(" Workalong, stop.\n"), "Workalong, stop.");
  assert.equal(cleanTranscript("Hey Workalong, can you explain the code in the router?"), "Hey Workalong, can you explain the code in the router?");
});
test("the phrases Whisper invents for noise are recognised", () => {
  for (const text of ["", ".", " Thank you.\n", "[typing]"]) assert.equal(isNoise(text), true);
  for (const text of ["Work alone. Stop.", "Thank you, now run the tests."]) assert.equal(isNoise(text), false);
});
test("words that only the hinted version contains are not trusted", () => {
  assert.equal(pickTranscript("Workalong, run the tests and then you can see it.", "Work along, can you hear me?"), "Work along, can you hear me?");
  assert.equal(pickTranscript("Workalong, stop.", "Or Callan, stop."), "Workalong, stop.");
  assert.equal(pickTranscript("Hey Workalong.", "Hey, work alone."), "Hey Workalong.");
});
