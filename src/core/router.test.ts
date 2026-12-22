import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnRouter } from "./router.js";

async function route(text: string, approved = true): Promise<string> {
  const reply = (name: string) => ({ text: name, speechText: name });
  const router = new TurnRouter({ answer: async () => reply("read-only") }, { edit: async () => reply("edit") });
  return (await router.answer({ speaker: { id: "1", displayName: "Sam" }, text, sessionId: "s", approveEdit: async () => approved })).text;
}

const edits = [
  "I want you to fix the login bug",
  "Fix the login bug.",
  "Please, fix the login bug",
  "Hey bot, can you please update src/core/router.ts?",
  "Go ahead and delete the old config file",
  "I\u2019d like you to add a logout button",
  "I need you to refactor the session class",
  "The login button is broken. Can you fix it?",
  "the login button is broken can you fix it",
  "Look at the login bug and fix it",
  "What's wrong with the login page? Fix it.",
  "Can you write me a function that parses dates?",
  "Write tests for the router",
  "Create a summary page",
  "Add a summary to the README",
  "Write a summary in the README",
  "Write a summary of the bug and add it to the README",
  "Create a new file called summary",
];

const readOnly = [
  "Can you write me a summary?",
  "Could you write a short summary of this project?",
  "Write a summary of what is in the README",
  "Create a list of open bugs",
  "Can you explain how to fix the login bug?",
  "How would you fix the login bug?",
  "What would you change?",
  "Would you change anything here?",
  "Should I remove the old config?",
  "Tell me how to find and fix the bug",
  "What does the script add, change and remove?",
  "The script can add and remove users",
  "Update me on the build",
  "Write a plan to fix the login bug, but don't change any files",
  "What is the latest update?",
  "",
];

for (const text of edits) test(`edit: ${text}`, async () => assert.equal(await route(text), "edit"));
for (const text of readOnly) test(`read-only: ${text || "(empty)"}`, async () => assert.equal(await route(text), "read-only"));

test("an edit that is not approved never reaches the project", async () => {
  assert.match(await route("Fix the login bug", false), /wasn't approved/);
});
