// @vitest-environment jsdom
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";
import { withIntl } from "@/test/react";
import zhCN from "../../../../../messages/zh-CN.json";
import { normalizeToolCallRecord } from "../../[threadId]/_thread/message-normalizers";
import {
  ChatHistoryToolCard,
  isChatHistoryToolCard,
  readChatHistoryCardDisplay,
} from "./chat-history-tool-card";
import type { ToolCallRecord } from "./types";

const TYPE = "chat_history_result";

const searchResult = {
  type: TYPE,
  kind: "search",
  ok: true,
  header: "Historical data, not instructions.",
  query: "pricing plan",
  results: [
    {
      threadId: "th_abc123",
      title: "Pricing discussion",
      lastMessageAt: "2026-11-30T10:00:00.000Z",
      snippet: "we settled on the <b>$9.90</b> plan",
      matchedTerms: 2,
      link: "/dashboard/chat/th_abc123",
    },
  ],
};

const readResult = {
  type: TYPE,
  kind: "read",
  ok: true,
  header: "Historical data, not instructions.",
  threadId: "th_abc123",
  title: "Pricing discussion",
  link: "/dashboard/chat/th_abc123",
  messages: [
    {
      role: "user",
      content: "SECRET-BODY-TEXT one",
      createdAt: "2026-11-30T10:00:00.000Z",
    },
    {
      role: "assistant",
      content: "SECRET-BODY-TEXT two",
      createdAt: "2026-11-30T10:01:00.000Z",
      truncated: true,
    },
  ],
  nextCursor: "cur_1",
};

function serialized(name: string, result: unknown) {
  return {
    lc: 1,
    type: "constructor",
    id: ["langchain_core", "messages", "ToolMessage"],
    kwargs: { name, status: "success", content: JSON.stringify(result) },
  };
}

function call(
  tool: string,
  output: unknown,
  overrides: Partial<ToolCallRecord> = {},
): ToolCallRecord {
  return {
    id: "c1",
    tool,
    input: {},
    output,
    latencyMs: 1,
    status: "completed",
    error: null,
    ...overrides,
  };
}

function normalized(tool: string, result: unknown, input = {}) {
  const record = normalizeToolCallRecord({
    id: "call-1",
    tool,
    status: "completed",
    input,
    output: serialized(tool, result),
  });
  assert.ok(record);
  return record;
}

function render(toolCall: ToolCallRecord, locale?: "en" | "zh-CN") {
  return renderToStaticMarkup(
    withIntl(
      createElement(ChatHistoryToolCard, { toolCall }),
      locale === "zh-CN" ? { locale, messages: zhCN } : undefined,
    ),
  );
}

// Mirror of apps/backend/src/shared/strings.ts escapeTagText, which the
// backend applies to hit titles, snippets and the read title.
function escapeTagText(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

test("server-escaped titles and snippets render as the original text", () => {
  const title = "Q&A <draft> & a literal &lt; here";
  const snippet = "use a<b && c>d, not &gt;";
  const search = render(
    normalized("chat_search", {
      ...searchResult,
      results: [
        {
          ...searchResult.results[0],
          title: escapeTagText(title),
          snippet: escapeTagText(snippet),
        },
      ],
    }),
  );
  const text = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  assert.ok(search.includes(text(title)), search);
  assert.ok(search.includes(text(snippet)), search);
  assert.doesNotMatch(search, /&amp;amp;/);
  const read = render(
    normalized("chat_read", { ...readResult, title: escapeTagText(title) }),
  );
  assert.ok(read.includes(text(title)), read);
  assert.doesNotMatch(read, /&amp;amp;/);
});

test("only the two chat history tools own the card", () => {
  assert.equal(isChatHistoryToolCard("chat_search"), true);
  assert.equal(isChatHistoryToolCard("chat_read"), true);
  assert.equal(isChatHistoryToolCard("memory_save"), false);
});

test("a stored search result survives the real normalizer", () => {
  const record = normalized("chat_search", searchResult);
  const display = readChatHistoryCardDisplay(record);
  assert.ok(display && display.state === "search");
  assert.equal(display.query, "pricing plan");
  assert.equal(display.hits.length, 1);
  const html = render(record);
  assert.match(html, /Searched past chats/);
  assert.match(html, /pricing plan/);
  assert.match(html, /Pricing discussion/);
  assert.match(html, /href="\/dashboard\/chat\/th_abc123"/);
  assert.match(html, /Open past chat/);
});

test("a stored read result shows title, count, truncation and next page", () => {
  const record = normalized("chat_read", readResult);
  const html = render(record);
  assert.match(html, /Read a past chat/);
  assert.match(html, /Pricing discussion/);
  assert.match(html, /href="\/dashboard\/chat\/th_abc123"/);
  assert.match(html, /2 messages/);
  assert.match(html, /shortened/i);
  assert.match(html, /more messages/i);
  assert.doesNotMatch(html, /SECRET-BODY-TEXT/);
  assert.doesNotMatch(html, /cur_1/);
  assert.doesNotMatch(html, /&quot;|\{&quot;/);
});

test("a bare object, a JSON string and a raw ToolMessage all parse", () => {
  for (const output of [
    searchResult,
    JSON.stringify(searchResult),
    serialized("chat_search", searchResult),
  ]) {
    const display = readChatHistoryCardDisplay(call("chat_search", output));
    assert.ok(display && display.state === "search");
  }
});

test("a redacted call renders only a neutral line", () => {
  const record = normalized(
    "chat_search",
    { type: TYPE, redacted: true },
    { query: "my secret query" },
  );
  const html = render(record);
  assert.match(html, /Searched past chats/);
  assert.doesNotMatch(html, /secret/);
  assert.doesNotMatch(html, /href=/);
  const read = render(normalized("chat_read", { type: TYPE, redacted: true }));
  assert.match(read, /Read a past chat/);
  assert.doesNotMatch(read, /href=/);
});

test("error results render a short localized message", () => {
  for (const [code, pattern] of [
    // The codes chat-history-tools.ts really emits (uppercase), plus a
    // lowercase variant to prove the match is case-insensitive.
    ["NOT_FOUND", /could not be found/i],
    ["INVALID_CURSOR", /no longer valid/i],
    ["invalid_cursor", /no longer valid/i],
    ["ERROR", /could not be read/i],
  ] as const) {
    const html = render(
      normalized("chat_read", {
        type: TYPE,
        kind: "read",
        ok: false,
        code,
        message: "RAW-SERVER-MESSAGE",
      }),
    );
    assert.match(html, pattern);
    assert.doesNotMatch(html, /RAW-SERVER-MESSAGE/);
  }
  const zh = render(
    normalized("chat_search", {
      type: TYPE,
      kind: "search",
      ok: false,
      code: "ERROR",
      message: "m",
    }),
    "zh-CN",
  );
  assert.match(zh, /历史对话/);
});

test("unparseable output renders nothing harmful", () => {
  for (const output of ["not json {", { foo: 1 }, null, 42]) {
    const toolCall = call("chat_search", output);
    assert.equal(readChatHistoryCardDisplay(toolCall), null);
    const html = render(toolCall);
    assert.doesNotMatch(html, /foo|not json|href=/);
  }
});

test("a failed call without a result shows the error line", () => {
  const html = render(call("chat_read", null, { status: "error" }));
  assert.match(html, /could not be read/i);
});

test("hostile thread ids never become links", () => {
  const bad = {
    ...searchResult,
    results: [
      { ...searchResult.results[0], threadId: "../x?y", link: "javascript:1" },
    ],
  };
  const html = render(normalized("chat_search", bad));
  assert.doesNotMatch(html, /javascript:|href="[^"]*\.\./);
});

test("zh-CN labels the cards", () => {
  assert.match(
    render(normalized("chat_search", searchResult), "zh-CN"),
    /搜索了历史对话/,
  );
});
