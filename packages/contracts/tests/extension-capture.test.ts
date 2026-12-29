import assert from "node:assert/strict";
import test from "node:test";
import {
  captureMessageSchema,
  pagePinMessageSchema,
  pageReadMessageSchema,
  pageReadResultMessageSchema,
  pageTitleMessageSchema,
  PAGE_TITLE,
} from "../src/extension-capture";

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

test("pagePinMessageSchema takes only a pinId", () => {
  assert.equal(
    pagePinMessageSchema.safeParse({
      type: "sourceweft:page-pin",
      version: 1,
      pinId: "pin_1",
    }).success,
    true,
  );
  assert.equal(
    pagePinMessageSchema.safeParse({
      type: "sourceweft:page-pin",
      version: 1,
      pinId: "pin_1",
      url: "https://example.com",
    }).success,
    false,
  );
});

test("pageReadMessageSchema: unknown version or want must not parse", () => {
  const base = {
    type: "sourceweft:page-read",
    version: 1,
    id: "req_1",
    pinId: "pin_1",
    want: "text",
  };
  assert.equal(pageReadMessageSchema.safeParse(base).success, true);
  assert.equal(
    pageReadMessageSchema.safeParse({ ...base, version: 2 }).success,
    false,
  );
  assert.equal(
    pageReadMessageSchema.safeParse({ ...base, want: "pdf" }).success,
    false,
  );
  assert.equal(
    pageReadMessageSchema.safeParse({ ...base, want: "video" }).success,
    false,
  );
});

test("pageReadResultMessageSchema accepts a failure status with no pages, and ok with pages", () => {
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "declined",
    }).success,
    true,
  );
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "ok",
      pages: [
        {
          url: "https://example.com",
          title: "A",
          text: "body",
          kind: "page",
          truncated: false,
        },
      ],
    }).success,
    true,
  );
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "not_a_real_status",
    }).success,
    false,
  );
});

test("pages are allowed only on the ok branch", () => {
  const okPage = {
    url: "https://example.com",
    title: "A",
    text: "body",
    kind: "page",
    truncated: false,
  };
  // declined (or any other failure status) + pages must not parse.
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "declined",
      pages: [okPage],
    }).success,
    false,
  );
  // ok with no pages, or an empty pages array, must not parse either.
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "ok",
    }).success,
    false,
  );
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "req_1",
      status: "ok",
      pages: [],
    }).success,
    false,
  );
});

test("each result page carries kind: page or selection", () => {
  const base2 = {
    type: "sourceweft:page-read-result",
    version: 1,
    id: "req_1",
    status: "ok",
  };
  for (const kind of ["page", "selection"]) {
    assert.equal(
      pageReadResultMessageSchema.safeParse({
        ...base2,
        pages: [
          { url: "https://example.com", title: "A", text: "body", kind, truncated: false },
        ],
      }).success,
      true,
      kind,
    );
  }
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      ...base2,
      pages: [
        {
          url: "https://example.com",
          title: "A",
          text: "body",
          kind: "screenshot",
          truncated: false,
        },
      ],
    }).success,
    false,
  );
  assert.equal(
    pageReadResultMessageSchema.safeParse({
      ...base2,
      pages: [{ url: "https://example.com", title: "A", text: "body", truncated: false }],
    }).success,
    false,
  );
});

test("a capture upload takes a toolCallId and 1-3 read pages, nothing else", async () => {
  const { currentPageCaptureUploadSchema } = await import(
    "../src/extension-capture"
  );
  const page = {
    url: "https://example.com/a",
    title: "A",
    text: "hello",
    kind: "page",
    truncated: false,
  };
  assert.equal(
    currentPageCaptureUploadSchema.safeParse({
      toolCallId: "call_1",
      pages: [page],
    }).success,
    true,
  );
  for (const bad of [
    { toolCallId: "call_1", pages: [] },
    { toolCallId: "call_1", pages: [page, page, page, page] },
    { toolCallId: "", pages: [page] },
    { toolCallId: "call_1", pages: [page], status: "ok" },
    { toolCallId: "call_1", pages: [{ ...page, image: "data:" }] },
  ]) {
    assert.equal(
      currentPageCaptureUploadSchema.safeParse(bad).success,
      false,
      JSON.stringify(bad).slice(0, 80),
    );
  }
});

test("pageTitleMessageSchema carries a title or null, and no url", () => {
  const head = { type: PAGE_TITLE, version: 1 };
  assert.equal(PAGE_TITLE, "sourceweft:page-title");
  assert.equal(
    pageTitleMessageSchema.safeParse({ ...head, title: "A page" }).success,
    true,
  );
  assert.equal(
    pageTitleMessageSchema.safeParse({ ...head, title: null }).success,
    true,
  );
  for (const bad of [
    { ...head },
    { ...head, title: "" },
    { ...head, title: "x".repeat(201) },
    { ...head, title: "A", url: "https://a.b" },
    { ...head, version: 2, title: "A" },
  ]) {
    assert.equal(pageTitleMessageSchema.safeParse(bad).success, false);
  }
});
