import assert from "node:assert/strict";
import test from "node:test";
import { listThreadMessagesResponseSchema } from "../src/stream";

// Issue #810 (I3): the message-list read carries a pagination-independent
// browser signal the chat view uses to gate remote markdown images. The field
// must be optional so an older server that omits it and an older client that
// ignores it both keep working across a deploy.

test("the message-list response accepts the browser signal as a boolean", () => {
  const parsed = listThreadMessagesResponseSchema.safeParse({
    items: [],
    nextCursor: null,
    threadUsedBrowser: true,
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.data.threadUsedBrowser, true);

  const off = listThreadMessagesResponseSchema.safeParse({
    items: [],
    threadUsedBrowser: false,
  });
  assert.equal(off.success, true);
  assert.equal(off.success && off.data.threadUsedBrowser, false);
});

test("the browser signal is optional (deploy safety: an older server omits it)", () => {
  const parsed = listThreadMessagesResponseSchema.safeParse({
    items: [],
    nextCursor: null,
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.data.threadUsedBrowser, undefined);
});

test("a non-boolean browser signal is rejected", () => {
  const parsed = listThreadMessagesResponseSchema.safeParse({
    items: [],
    // A caller must never smuggle anything but a boolean into this field.
    threadUsedBrowser: "yes",
  });
  assert.equal(parsed.success, false);
});
