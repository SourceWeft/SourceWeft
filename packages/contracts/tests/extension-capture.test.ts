import assert from "node:assert/strict";
import test from "node:test";
import { captureMessageSchema } from "../src/extension-capture";

const base = {
  type: "sourceweft:capture",
  version: 1,
  id: "c1",
  url: "https://example.com/a",
  title: "A",
};
const page = { ...base, kind: "page", text: "body", truncated: false };

const accepts = (value: unknown) =>
  captureMessageSchema.safeParse(value).success;

test("captureMessageSchema accepts each kind", () => {
  assert.equal(accepts(page), true);
  assert.equal(accepts({ ...page, kind: "selection" }), true);
  assert.equal(
    accepts({ ...base, kind: "screenshot", image: "data:image/png;base64,aa" }),
    true,
  );
  assert.equal(accepts({ ...base, kind: "link" }), true);
});

test("captureMessageSchema refuses what the app must not take", () => {
  for (const wrong of [
    { ...page, url: "file:///etc/passwd" },
    { ...page, version: 2 },
    { ...page, extra: 1 },
    { ...page, text: "" },
    { ...page, text: "a".repeat(60_001) },
    { ...page, title: "t".repeat(201) },
    { ...base, kind: "screenshot", image: "data:image/svg+xml;base64,aa" },
    { ...base, kind: "link", text: "no" },
  ])
    assert.equal(accepts(wrong), false, JSON.stringify(wrong).slice(0, 120));
});
