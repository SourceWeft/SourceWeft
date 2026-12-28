import assert from "node:assert/strict";
import test from "node:test";
import {
  READ_CURRENT_PAGE_TOOL_DESCRIPTION,
  onScreenContextAgentToolDefs,
  readCurrentPageAgentTool,
  readCurrentPageInputSchema,
} from "../src/agent-tool-defs";

test("input schema has no url or tab field", () => {
  const base = { want: "text", reason: "the user asked about this page" };
  assert.equal(readCurrentPageInputSchema.safeParse(base).success, true);
  for (const extra of [
    { url: "https://example.com" },
    { tabId: 1 },
    { title: "Product Hunt" },
  ]) {
    assert.equal(
      readCurrentPageInputSchema.safeParse({ ...base, ...extra }).success,
      false,
      JSON.stringify(extra),
    );
  }
});

test("input schema restricts want to text, screenshot or tabs", () => {
  for (const want of ["text", "screenshot", "tabs"]) {
    assert.equal(
      readCurrentPageInputSchema.safeParse({ want, reason: "ok" }).success,
      true,
      want,
    );
  }
  for (const want of ["pdf", "youtube", "video"]) {
    assert.equal(
      readCurrentPageInputSchema.safeParse({ want, reason: "ok" }).success,
      false,
      want,
    );
  }
});

test("input schema requires a non-empty, bounded reason", () => {
  assert.equal(
    readCurrentPageInputSchema.safeParse({ want: "text", reason: "" }).success,
    false,
  );
  assert.equal(
    readCurrentPageInputSchema.safeParse({
      want: "text",
      reason: "x".repeat(201),
    }).success,
    false,
  );
});

test("registered as a backend-bound, off-by-default, root_only browser tool", () => {
  assert.equal(readCurrentPageAgentTool.name, "read_current_page");
  assert.equal(readCurrentPageAgentTool.domain, "browser");
  assert.equal(readCurrentPageAgentTool.executionScope, "root_only");
  assert.equal(readCurrentPageAgentTool.defaultPermission, "allow");
  assert.equal(readCurrentPageAgentTool.activation.default, "off");
  assert.ok(
    readCurrentPageAgentTool.executionTimeoutMs !== undefined &&
      readCurrentPageAgentTool.executionTimeoutMs <= 10 * 60 * 1000,
  );
  assert.deepEqual(onScreenContextAgentToolDefs, [readCurrentPageAgentTool]);
});

test("the tool description names no url, tab or title input and promises no retry", () => {
  assert.match(READ_CURRENT_PAGE_TOOL_DESCRIPTION, /side panel/);
  assert.match(READ_CURRENT_PAGE_TOOL_DESCRIPTION, /no url/i);
  assert.doesNotMatch(READ_CURRENT_PAGE_TOOL_DESCRIPTION, /retry|try again/i);
});

test("the tool description says when to read first and when not to read", () => {
  assert.match(
    READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    /Call it first when the user points at what is in front of them/,
  );
  assert.match(
    READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    /a \/kb source with a similar title is not this page/,
  );
  assert.match(
    READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    /Do not call it when the message already holds what you need/,
  );
  assert.match(
    READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    /names a \/kb source, file or attachment/,
  );
});
