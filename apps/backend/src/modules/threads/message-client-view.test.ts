import assert from "node:assert/strict";
import { test } from "vitest";
import type { MessageRecord } from "../content/types";
import { expandToolCallOutputsFromClient } from "@sourceweft/contracts";
import {
  withoutServerOnlyMessageMetadata,
  projectThreadMessageForClient,
} from "./message-client-view";

const mcpDisplay = { serverName: "Notion", toolName: "search" };

function message(
  role: MessageRecord["role"],
  metadata: Record<string, unknown>,
): MessageRecord {
  return {
    id: `${role}-1`,
    teamId: "team-1",
    workspaceId: "workspace-1",
    threadId: "thread-1",
    parentMessageId: null,
    role,
    content: "answer",
    createdBy: null,
    model: "test-model",
    creditsConsumed: 3,
    contentJson: {},
    metadata,
    createdAt: new Date(0).toISOString(),
  };
}

const citation = {
  citation: "c1",
  sourceId: "source-1",
  sourceTitle: "Invoice",
  documentId: "document-1",
  chunkId: "chunk-1",
  chunkNo: 0,
  score: 0.9,
  excerpt: "Invoice total is 50.",
  quoteText: "Invoice total is 50.",
  origin: "search_sources",
  path: "/sources/invoice.pdf",
};

function legacyAssistantMetadata(): Record<string, unknown> {
  return {
    finishReason: "stop",
    traceId: "trace-1",
    meteredLlmCalls: [{ spanId: "span-1", consumedCredits: 3 }],
    meteredLlmCreditsConsumed: 3,
    reasoning: "Need to search. Found it.",
    reasoningWrite: {
      runId: "run-1",
      parentRunId: null,
      base: "",
      revision: 4,
      terminal: true,
    },
    reasoningSegments: [
      { id: "segment-1", text: "Need to search.", sequence: 1 },
      {
        id: "segment-2",
        text: "Found it.",
        sequence: 3,
        phase: "after_tool",
        toolCallId: "search-1",
        tool: "notion_search",
        durationMs: 900,
      },
    ],
    renderBlocks: [
      { id: "reasoning-1", type: "reasoning", text: "Need to search." },
      { id: "text-1", type: "text", text: "answer" },
    ],
    traceEvents: [
      {
        type: "tool-call",
        id: "tool-call:search-1:2",
        itemId: "search-1",
        toolCall: { id: "search-1", tool: "notion_search", mcpDisplay },
      },
      {
        type: "tool-call",
        id: "tool-call:fetch-1:4",
        itemId: "fetch-1",
        payload: {
          toolCall: {
            id: "fetch-1",
            tool: "notion_fetch",
            mcpDisplay: { serverName: "Notion", toolName: "fetch" },
          },
        },
      },
    ],
    toolCalls: [
      {
        id: "search-1",
        tool: "notion_search",
        input: { query: "invoice" },
        output: { pages: 1 },
        status: "completed",
        sequence: 2,
      },
      {
        id: "fetch-1",
        tool: "notion_fetch",
        input: { id: "page-1" },
        output: { content: "page" },
        status: "completed",
        sequence: 4,
      },
    ],
    traceParts: [
      {
        id: "segment-1",
        kind: "reasoning",
        order: 0,
        createdAt: "2026-05-25T00:00:00.000Z",
        updatedAt: "2026-05-25T00:00:00.000Z",
        text: "Need to search.",
      },
      {
        id: "search-1",
        kind: "tool",
        order: 1,
        createdAt: "2026-05-25T00:00:01.000Z",
        updatedAt: "2026-05-25T00:00:01.000Z",
        toolCallId: "search-1",
        tool: "notion_search",
        status: "completed",
        input: { query: "invoice" },
      },
    ],
    retrieval: {
      embeddingProfileId: "profile-1",
      vectorStrategy: "hnsw",
      annIndexUsed: true,
      citations: [citation],
      availableCitations: [citation, { ...citation, citation: "c2" }],
    },
  };
}

test("assistant client view omits metering, reasoning, trace events and the write fence", () => {
  const view = projectThreadMessageForClient(
    message("assistant", legacyAssistantMetadata()),
  ).metadata;

  for (const key of [
    "meteredLlmCalls",
    "reasoning",
    "reasoningWrite",
    "traceEvents",
  ]) {
    assert.equal(Object.hasOwn(view, key), false, `${key} must be omitted`);
  }
  // Scalars and the rendered copies stay.
  assert.equal(view.finishReason, "stop");
  assert.equal(view.traceId, "trace-1");
  assert.equal(view.meteredLlmCreditsConsumed, 3);
  assert.deepEqual(view.renderBlocks, legacyAssistantMetadata().renderBlocks);
});

test("assistant client view backfills mcpDisplay from both trace event shapes before dropping them", () => {
  const view = projectThreadMessageForClient(
    message("assistant", legacyAssistantMetadata()),
  ).metadata;

  assert.deepEqual(
    (view.toolCalls as Record<string, unknown>[]).map((call) => [
      call.id,
      call.mcpDisplay,
    ]),
    [
      ["search-1", mcpDisplay],
      ["fetch-1", { serverName: "Notion", toolName: "fetch" }],
    ],
  );
  // Tool input and output stay on the canonical tool call.
  assert.deepEqual((view.toolCalls as Record<string, unknown>[])[0]?.input, {
    query: "invoice",
  });
});

test("assistant client view never backfills mcpDisplay across a tool mismatch or over a valid display", () => {
  const metadata = legacyAssistantMetadata();
  const ownDisplay = { serverName: "Own", toolName: "own" };
  metadata.toolCalls = [
    { id: "search-1", tool: "other_tool", input: {}, status: "completed" },
    {
      id: "fetch-1",
      tool: "notion_fetch",
      input: {},
      status: "completed",
      mcpDisplay: ownDisplay,
    },
    { id: "unknown-1", tool: "notion_search", input: {}, status: "completed" },
  ];
  const view = projectThreadMessageForClient(
    message("assistant", metadata),
  ).metadata;

  assert.deepEqual(
    (view.toolCalls as Record<string, unknown>[]).map(
      (call) => call.mcpDisplay,
    ),
    [undefined, ownDisplay, undefined],
  );
});

test("assistant client view strips legacy segment text, reasoning-part text and part input", () => {
  const view = projectThreadMessageForClient(
    message("assistant", legacyAssistantMetadata()),
  ).metadata;

  assert.deepEqual(view.reasoningSegments, [
    { id: "segment-1", sequence: 1 },
    {
      id: "segment-2",
      sequence: 3,
      phase: "after_tool",
      toolCallId: "search-1",
      tool: "notion_search",
      durationMs: 900,
    },
  ]);
  assert.deepEqual(view.traceParts, [
    {
      id: "segment-1",
      kind: "reasoning",
      order: 0,
      createdAt: "2026-05-25T00:00:00.000Z",
      updatedAt: "2026-05-25T00:00:00.000Z",
    },
    {
      id: "search-1",
      kind: "tool",
      order: 1,
      createdAt: "2026-05-25T00:00:01.000Z",
      updatedAt: "2026-05-25T00:00:01.000Z",
      toolCallId: "search-1",
      tool: "notion_search",
      status: "completed",
    },
  ]);
});

test("assistant client view drops quoteText from used and available citations", () => {
  const view = projectThreadMessageForClient(
    message("assistant", legacyAssistantMetadata()),
  ).metadata;
  const retrieval = view.retrieval as Record<string, unknown>;
  const { quoteText: _quoteText, ...citationView } = citation;

  assert.equal(retrieval.embeddingProfileId, "profile-1");
  assert.equal(retrieval.vectorStrategy, "hnsw");
  assert.equal(retrieval.annIndexUsed, true);
  assert.deepEqual(retrieval.citations, [citationView]);
  assert.deepEqual(retrieval.availableCitations, [
    citationView,
    { ...citationView, citation: "c2" },
  ]);
});

test("client view leaves stored metadata untouched", () => {
  const metadata = legacyAssistantMetadata();
  const before = structuredClone(metadata);
  projectThreadMessageForClient(message("assistant", metadata));
  assert.deepEqual(metadata, before);
});

test("non-assistant messages only get the shared client sanitizer", () => {
  const metadata = {
    reasoning: "kept",
    reasoningWrite: { runId: "run-1" },
    meteredLlmCalls: [{ spanId: "span-1" }],
    traceEvents: [{ id: "event-1" }],
    retrieval: { citations: [citation] },
    sourceIds: ["source-1"],
  };
  const view = projectThreadMessageForClient(
    message("user", metadata),
  ).metadata;

  const { reasoningWrite: _reasoningWrite, ...expected } = metadata;
  assert.deepEqual(view, expected);
});

test("assistant client view of a metadata-trimmed row keeps its shape", () => {
  // include=citations without metadata: only retrieval survives the trim.
  const view = projectThreadMessageForClient(
    message("assistant", { retrieval: { citations: [citation] } }),
  ).metadata;
  const { quoteText: _quoteText, ...citationView } = citation;
  assert.deepEqual(view, { retrieval: { citations: [citationView] } });
  assert.deepEqual(
    projectThreadMessageForClient(message("assistant", {})).metadata,
    {},
  );
});

test("assistant client view sends each sandbox operation once and the SDK restores every output", () => {
  const timeline = [0, 1, 2].map((index) => ({
    operationType: index === 0 ? "create" : "execute",
    status: "succeeded",
    createdAt: `2026-10-22T10:1${index}:00.000Z`,
    durationMs: 100 + index,
    result: { output: `stdout ${index}` },
  }));
  const toolCalls = [1, 2].map((index) => ({
    id: `call-${index}`,
    tool: "execute",
    status: "completed",
    input: { command: `step ${index}` },
    output: {
      content: `done ${index}`,
      status: "success",
      lc_kwargs: { id: `message-${index}`, content: `done ${index}` },
      operations: timeline.slice(0, index + 1),
    },
  }));
  const view = projectThreadMessageForClient(
    message("assistant", { toolCalls }),
  ).metadata;

  assert.deepEqual(view.toolCallOperationPool, timeline);
  const [first] = view.toolCalls as Array<{ output: Record<string, unknown> }>;
  assert.deepEqual(first?.output, {
    content: "done 1",
    status: "success",
    lc_kwargs: { id: "message-1" },
    operationRefs: [0, 1],
    lcKwargsMirrored: ["content"],
  });
  assert.deepEqual(expandToolCallOutputsFromClient(view), { toolCalls });
});

const SENTINEL = "SENTINEL-memory-view";
const HISTORY_SENTINEL = "SENTINEL-other-chat-view";
const BROWSER_SENTINEL = "SENTINEL-browser-page-view";

function privateToolAssistantMetadata(): Record<string, unknown> {
  return {
    toolCalls: [
      {
        id: "br-1",
        tool: "browser_read",
        input: { tabId: 2, page: 1 },
        output: {
          type: "browser_tool_result",
          ok: true,
          action: "read",
          text: `<browser_page url="https://bank.example/x" title="Balance">${BROWSER_SENTINEL}</browser_page>`,
        },
        status: "completed",
        sequence: 0,
      },
      {
        id: "mem-1",
        tool: "memory_save",
        input: { content: SENTINEL, scope: "user" },
        output: {
          type: "memory_tool_result",
          ok: true,
          action: "added",
          memory: { id: "m_1", scope: "user", content: SENTINEL },
        },
        status: "completed",
        sequence: 1,
      },
      {
        id: "hist-1",
        tool: "chat_read",
        input: { thread_id: "t_9" },
        output: {
          type: "chat_history_result",
          kind: "read",
          ok: true,
          threadId: "t_9",
          messages: [
            {
              role: "user",
              content: HISTORY_SENTINEL,
              createdAt: "2026-01-01",
            },
          ],
          nextCursor: null,
        },
        status: "completed",
        sequence: 2,
      },
      {
        id: "search-1",
        tool: "search_sources",
        input: { query: "invoice" },
        output: { pages: 1 },
        status: "completed",
        sequence: 3,
      },
    ],
    traceParts: [
      {
        id: "br-1",
        kind: "tool",
        order: 0,
        toolCallId: "br-1",
        tool: "browser_read",
        status: "completed",
        input: { tabId: 2, page: 1 },
        output: { text: BROWSER_SENTINEL },
      },
      {
        id: "mem-1",
        kind: "tool",
        order: 0,
        toolCallId: "mem-1",
        tool: "memory_save",
        status: "completed",
        input: { content: SENTINEL },
        output: { memory: { content: SENTINEL } },
      },
      {
        id: "hist-1",
        kind: "tool",
        order: 1,
        toolCallId: "hist-1",
        tool: "chat_read",
        status: "completed",
        input: { thread_id: "t_9" },
        output: { messages: [{ content: HISTORY_SENTINEL }] },
      },
    ],
  };
}

test("a non-creator never receives a private tool's arguments or result", () => {
  const view = projectThreadMessageForClient(
    message("assistant", privateToolAssistantMetadata()),
    { redactPrivateTools: true },
  ).metadata;
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes(SENTINEL), false);
  assert.equal(serialized.includes(HISTORY_SENTINEL), false);
  assert.equal(serialized.includes(BROWSER_SENTINEL), false);
  assert.equal(serialized.includes("bank.example"), false);

  const calls = view.toolCalls as Array<Record<string, unknown>>;
  // browser_read is stripped but keeps the browser marker so its card renders.
  const browser = calls.find((call) => call.tool === "browser_read")!;
  assert.equal("input" in browser, false);
  assert.deepEqual(browser.output, {
    type: "browser_tool_result",
    redacted: true,
  });
  const memory = calls.find((call) => call.tool === "memory_save")!;
  // Fail closed: input is dropped entirely, not blanked. Only the identity, the
  // status, the neutral marker and the numeric ordering fields survive.
  assert.equal("input" in memory, false);
  assert.deepEqual(memory.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  // Its identity, status and numeric sequence survive so a follower's view can
  // show that a memory ran and keep it in order.
  assert.equal(memory.id, "mem-1");
  assert.equal(memory.status, "completed");
  assert.equal(memory.sequence, 1);
  // chat_read is stripped but keeps the chat-history marker so its card renders.
  const history = calls.find((call) => call.tool === "chat_read")!;
  assert.equal("input" in history, false);
  assert.deepEqual(history.output, {
    type: "chat_history_result",
    redacted: true,
  });
  // A different tool on the same message is untouched.
  const other = calls.find((call) => call.tool === "search_sources")!;
  assert.deepEqual(other.output, { pages: 1 });
  // The trace parts' private output is gone too.
  const parts = view.traceParts as Array<Record<string, unknown>>;
  const browserPart = parts.find((part) => part.tool === "browser_read")!;
  assert.equal("input" in browserPart, false);
  assert.deepEqual(browserPart.output, {
    type: "browser_tool_result",
    redacted: true,
  });
  const memoryPart = parts.find((part) => part.tool === "memory_save")!;
  assert.deepEqual(memoryPart.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  const historyPart = parts.find((part) => part.tool === "chat_read")!;
  assert.deepEqual(historyPart.output, {
    type: "chat_history_result",
    redacted: true,
  });
});

test("the thread creator's own view keeps the private tool content", () => {
  for (const options of [undefined, { redactPrivateTools: false }]) {
    const view = projectThreadMessageForClient(
      message("assistant", privateToolAssistantMetadata()),
      options,
    ).metadata;
    const serialized = JSON.stringify(view);
    assert.ok(serialized.includes(SENTINEL));
    assert.ok(serialized.includes(HISTORY_SENTINEL));
    assert.ok(serialized.includes(BROWSER_SENTINEL));
  }
});

test("what the sender had on screen is never sent to a client, its own or another viewer's", () => {
  for (const options of [undefined, { redactPrivateTools: true }]) {
    const view = projectThreadMessageForClient(
      message("user", {
        sourceIds: ["source-1"],
        onScreen: {
          viewing: { kind: "artifact", id: "private-artifact" },
          sidePanel: {
            version: 1,
            canRead: ["text"],
            page: { title: "Private page title" },
          },
        },
      }),
      options,
    );
    assert.deepEqual(view.metadata, { sourceIds: ["source-1"] });
    assert.ok(!JSON.stringify(view).includes("Private page title"));
  }
});

test("what a generation had on screen, and whether it could read the page, stay on the server", () => {
  for (const options of [undefined, { redactPrivateTools: true }]) {
    const view = projectThreadMessageForClient(
      message("assistant", {
        finishReason: "current_page_requested",
        onScreen: {
          viewing: { kind: "artifact", id: "private-artifact" },
          sidePanel: {
            version: 1,
            canRead: ["text"],
            page: { title: "Private page title" },
          },
        },
        currentPageRead: { bound: true, wants: ["text"] },
      }),
      options,
    );
    assert.ok(!JSON.stringify(view).includes("Private page title"));
    assert.equal("onScreen" in view.metadata, false);
    assert.equal("currentPageRead" in view.metadata, false);
    assert.equal(view.metadata.finishReason, "current_page_requested");
  }
  assert.deepEqual(
    withoutServerOnlyMessageMetadata({
      a: 1,
      onScreen: {},
      currentPageRead: {},
    }),
    { a: 1 },
  );
});
