import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { describeAction } from "./codexActions.js";

const root = resolve("project");

test("commands are shown without their shell wrapper, with the result", () => {
  const command = `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command 'Get-Content src/main.ts'`;
  assert.deepEqual(describeAction({ type: "commandExecution", command }, false, root), ["> Get-Content src/main.ts"]);
  assert.deepEqual(describeAction({ type: "commandExecution", command, aggregatedOutput: "one\r\n\r\ntwo\n", exitCode: 0, durationMs: 1234 }, true, root), ["  | one", "  | two", "  done in 1.2s"]);
});
test("file changes show the path and the changed lines", () => {
  const item = { type: "fileChange", status: "completed", changes: [{ path: join(root, "docs", "a.md"), kind: { type: "add" }, diff: "hello\n" }] };
  assert.deepEqual(describeAction(item, true, root), [`created ${join("docs", "a.md")}`, "  | hello"]);
});
test("long output is shortened", () => {
  const lines = describeAction({ type: "commandExecution", command: "x", aggregatedOutput: "line\n".repeat(50), exitCode: 1 }, true, root);
  assert.equal(lines.length, 14);
  assert.match(lines[12], /38 more lines/);
});
