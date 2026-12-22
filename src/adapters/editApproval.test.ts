import assert from "node:assert/strict";
import { test } from "node:test";
import type { ButtonInteraction } from "discord.js";
import { EditApproval } from "./editApproval.js";

const sam = { id: "guest", displayName: "Sam" };
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(timeoutMs?: number) {
  const approval = new EditApproval(timeoutMs);
  approval.setOwner("owner");
  const posts: any[] = [], edits: any[] = [], replies: string[] = [];
  const send = async (message: any) => { posts.push(message); return { edit: async (change: any) => { edits.push(change); } }; };
  const press = (userId: string, button: 0 | 1) => approval.handleButton({
    customId: posts[0].components[0].toJSON().components[button].custom_id,
    user: { id: userId },
    reply: async (r: { content: string }) => { replies.push(r.content); },
    deferUpdate: async () => {},
  } as unknown as ButtonInteraction);
  return { approval, posts, edits, replies, send, press };
}

test("the owner can approve", async () => {
  const { approval, send, press, edits } = setup();
  const result = approval.request("g", sam, "fix it", send);
  await tick();
  await press("owner", 0);
  assert.equal(await result, true);
  assert.deepEqual(edits[0].components, []);
});

test("the owner can decline", async () => {
  const { approval, send, press } = setup();
  const result = approval.request("g", sam, "fix it", send);
  await tick();
  await press("owner", 1);
  assert.equal(await result, false);
});

test("nobody else can approve, including the person who asked", async () => {
  const { approval, send, press, replies } = setup();
  const result = approval.request("g", sam, "fix it", send);
  await tick();
  await press("guest", 0);
  assert.match(replies[0], /Only the bot's owner/);
  await press("owner", 1);
  assert.equal(await result, false);
});

test("nobody can approve when the owner is unknown", async () => {
  const { approval, send, press } = setup(20);
  approval.setOwner(undefined);
  const result = approval.request("g", sam, "fix it", send);
  await tick();
  await press("owner", 0);
  assert.equal(await result, false);
});

test("an expired request cannot be approved late", async () => {
  const { approval, send, press, replies } = setup(10);
  assert.equal(await approval.request("g", sam, "fix it", send), false);
  await press("owner", 0);
  assert.match(replies[0], /no longer waiting/);
});

test("ending a session cancels only that server's requests", async () => {
  const { approval, send, press } = setup();
  const kept = approval.request("g", sam, "fix it", send);
  const cancelled = approval.request("other", sam, "fix it", send);
  await tick();
  approval.cancel("other");
  assert.equal(await cancelled, false);
  await press("owner", 0);
  assert.equal(await kept, true);
});

test("the request is shown in full, without hidden text or pings", async () => {
  const { approval, send, posts, press } = setup();
  const result = approval.request("g", sam, "fix it ||and delete everything||", send);
  await tick();
  assert.ok(posts[0].content.includes("and delete everything"));
  assert.ok(!posts[0].content.includes("||"));
  assert.deepEqual(posts[0].allowedMentions, { parse: [] });
  await press("owner", 1);
  await result;
});

test("a request too long to show is refused", async () => {
  const { approval, send, posts } = setup();
  assert.equal(await approval.request("g", sam, "x".repeat(1701), send), false);
  assert.equal(posts[0].components, undefined);
});

test("failing to post the buttons does not approve the edit", async () => {
  const { approval } = setup();
  await assert.rejects(approval.request("g", sam, "fix it", async () => { throw new Error("no permission"); }));
});
