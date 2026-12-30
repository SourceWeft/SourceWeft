import assert from "node:assert/strict";
import test from "node:test";
import {
  CURRENT_PAGE_FINISH_REASON,
  CURRENT_PAGE_RESULT_TYPE,
  CURRENT_PAGE_WANT_KINDS,
  PAGE_READ_FAILURE_STATUSES,
  PAGE_READ_KINDS,
  PAGE_READ_STATUSES,
  READ_CURRENT_PAGE_TOOL_NAME,
  currentPageRequestSchema,
  currentPageResumeSchema,
  onScreenSchema,
} from "../src/on-screen";

test("parses a viewing reference by id alone", () => {
  const parsed = onScreenSchema.parse({
    viewing: { kind: "artifact", id: "art_1" },
  });
  assert.deepEqual(parsed, { viewing: { kind: "artifact", id: "art_1" } });
});

test("parses a side panel declaring what it can read", () => {
  const parsed = onScreenSchema.parse({
    sidePanel: { version: 1, canRead: ["text", "tabs"] },
  });
  assert.deepEqual(parsed, {
    sidePanel: { version: 1, canRead: ["text", "tabs"] },
  });
});

test("rejects a title or url at the top of sidePanel", () => {
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: [], url: "https://a.b" },
    }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: [], title: "Product Hunt" },
    }).success,
    false,
  );
});

test("parses the title of the page beside the side panel", () => {
  const parsed = onScreenSchema.parse({
    sidePanel: {
      version: 1,
      canRead: ["text"],
      page: { title: "Product Hunt" },
    },
  });
  assert.deepEqual(parsed, {
    sidePanel: {
      version: 1,
      canRead: ["text"],
      page: { title: "Product Hunt" },
    },
  });
});

test("rejects anything but a title in sidePanel.page, a url included", () => {
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: {
        version: 1,
        canRead: [],
        page: { title: "A", url: "https://a.b" },
      },
    }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: [], page: {} },
    }).success,
    false,
  );
});

test("puts the page title on one line, trimmed, at most 200 characters", () => {
  const parsed = onScreenSchema.parse({
    sidePanel: {
      version: 1,
      canRead: [],
      page: { title: `  First\n\tsecond\u0000 ${"x".repeat(300)}  ` },
    },
  });
  const title = parsed.sidePanel?.page?.title ?? "";
  assert.equal(title.length, 200);
  assert.ok(title.startsWith("First second x"));
  assert.doesNotMatch(title, /[\n\t\u0000]/);
});

test("does not split a character when cutting the page title", () => {
  const parsed = onScreenSchema.parse({
    sidePanel: {
      version: 1,
      canRead: [],
      page: { title: `${"x".repeat(199)}\u{1F600}tail` },
    },
  });
  assert.equal(parsed.sidePanel?.page?.title, "x".repeat(199));
});

test("an empty page title is the same as no page", () => {
  for (const title of ["", "   ", "\n\t"]) {
    assert.deepEqual(
      onScreenSchema.parse({
        sidePanel: { version: 1, canRead: [], page: { title } },
      }),
      { sidePanel: { version: 1, canRead: [] } },
    );
  }
});

test("rejects an unknown kind", () => {
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: ["video"] },
    }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      viewing: { kind: "video", id: "x" },
    }).success,
    false,
  );
});

test("rejects an empty id and an id over 128 characters", () => {
  assert.equal(
    onScreenSchema.safeParse({ viewing: { kind: "artifact", id: "" } }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      viewing: { kind: "artifact", id: "x".repeat(129) },
    }).success,
    false,
  );
});

test("empty object parses: both fields are independent and optional", () => {
  assert.deepEqual(onScreenSchema.parse({}), {});
});

test("PAGE_READ_KINDS lists exactly the five read capabilities", () => {
  assert.deepEqual(PAGE_READ_KINDS, [
    "text",
    "screenshot",
    "pdf",
    "youtube",
    "tabs",
  ]);
});

test("the read_current_page protocol constants are stable", () => {
  assert.equal(READ_CURRENT_PAGE_TOOL_NAME, "read_current_page");
  assert.equal(CURRENT_PAGE_RESULT_TYPE, "current_page_result");
  assert.equal(CURRENT_PAGE_FINISH_REASON, "current_page_requested");
  assert.deepEqual(CURRENT_PAGE_WANT_KINDS, ["text", "screenshot", "tabs"]);
});

test("PAGE_READ_STATUSES lists exactly the nine status codes", () => {
  assert.deepEqual(PAGE_READ_STATUSES, [
    "ok",
    "declined",
    "blocked",
    "unsupported",
    "no_text",
    "page_changed",
    "page_not_visible",
    "too_large",
    "failed",
  ]);
});

test("currentPageRequestSchema takes a want and a reason, no url or title", () => {
  const parsed = currentPageRequestSchema.parse({
    type: "current_page_request",
    schemaVersion: 1,
    id: "req_1",
    toolCallId: "call_1",
    want: "text",
    reason: "the user asked about this page",
  });
  assert.equal(parsed.want, "text");
  assert.equal(
    currentPageRequestSchema.safeParse({
      type: "current_page_request",
      schemaVersion: 1,
      id: "req_1",
      toolCallId: "call_1",
      want: "text",
      reason: "ok",
      url: "https://example.com",
    }).success,
    false,
  );
  assert.equal(
    currentPageRequestSchema.safeParse({
      type: "current_page_request",
      schemaVersion: 1,
      id: "req_1",
      toolCallId: "call_1",
      want: "pdf",
      reason: "ok",
    }).success,
    false,
  );
});

test("currentPageResumeSchema accepts an ok resume with a captureId", () => {
  const parsed = currentPageResumeSchema.parse({
    status: "ok",
    captureId: "cap_1",
  });
  assert.deepEqual(parsed, { status: "ok", captureId: "cap_1" });
});

test("PAGE_READ_FAILURE_STATUSES is exactly PAGE_READ_STATUSES minus ok", () => {
  assert.deepEqual(PAGE_READ_FAILURE_STATUSES, [
    "declined",
    "blocked",
    "unsupported",
    "no_text",
    "page_changed",
    "page_not_visible",
    "too_large",
    "failed",
  ]);
  assert.deepEqual(
    ["ok", ...PAGE_READ_FAILURE_STATUSES],
    PAGE_READ_STATUSES,
  );
});

test("a failed resume cannot carry a captureId", () => {
  for (const status of PAGE_READ_FAILURE_STATUSES) {
    assert.equal(
      currentPageResumeSchema.safeParse({ status, captureId: "cap_1" })
        .success,
      false,
      status,
    );
    assert.equal(
      currentPageResumeSchema.safeParse({ status }).success,
      true,
      status,
    );
  }
});

test("currentPageResumeSchema rejects an ok resume without a captureId", () => {
  assert.equal(
    currentPageResumeSchema.safeParse({ status: "ok" }).success,
    false,
  );
});
