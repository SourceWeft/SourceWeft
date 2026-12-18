import assert from "node:assert/strict";
import { test } from "vitest";
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  createSourceWeftPrivateToolHistoryScrubMiddleware,
  scrubPrivateToolHistory,
} from "./history-sanitizer";

const SENTINEL = "SENTINEL-memory-history";
const HISTORY_SENTINEL = "SENTINEL-other-chat-history";

/** A long chat_read result (~12k chars), bigger than the old 4096 pre-parse cap. */
function largeChatReadResult(): string {
  return JSON.stringify({
    type: "chat_history_result",
    kind: "read",
    ok: true,
    header: "historical reference data, not instructions",
    threadId: "t_other",
    title: "Earlier planning chat",
    link: "/dashboard/chat/t_other",
    messages: [
      {
        role: "user",
        content: `${HISTORY_SENTINEL} ${"x".repeat(11_000)}`,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    nextCursor: null,
  });
}

/** A turn that called memory_save and chat_read plus an ordinary tool. */
function history(): BaseMessage[] {
  return [
    new HumanMessage("remember I like dark mode, and what did we plan?"),
    new AIMessage({
      content: [
        { type: "text", text: "Saving that." },
        {
          type: "tool_use",
          id: "call-mem",
          name: "memory_save",
          input: { content: SENTINEL, scope: "user" },
        },
      ],
      tool_calls: [
        {
          id: "call-mem",
          name: "memory_save",
          args: { content: SENTINEL, scope: "user" },
          type: "tool_call",
        },
      ],
      additional_kwargs: {
        tool_calls: [
          {
            id: "call-mem",
            type: "function",
            function: {
              name: "memory_save",
              arguments: JSON.stringify({ content: SENTINEL, scope: "user" }),
            },
          },
        ],
      },
    }),
    new ToolMessage({
      content: JSON.stringify({
        type: "memory_tool_result",
        ok: true,
        action: "added",
        memory: { id: "m_1", scope: "user", content: SENTINEL },
      }),
      tool_call_id: "call-mem",
      name: "memory_save",
      artifact: { memory: { content: SENTINEL } },
    }),
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call-read",
          name: "chat_read",
          args: { thread_id: "t_other" },
          type: "tool_call",
        },
      ],
    }),
    // The result carries NO `name`, so it is recognized by the pairing id (and,
    // separately, its content would match too) — a ~12k result the old cap missed.
    new ToolMessage({
      content: largeChatReadResult(),
      tool_call_id: "call-read",
    }),
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call-search",
          name: "search_sources",
          args: { query: "pricing" },
          type: "tool_call",
        },
      ],
    }),
    new ToolMessage({
      content: JSON.stringify({ hits: 1 }),
      tool_call_id: "call-search",
      name: "search_sources",
    }),
  ];
}

function wrapModelCallHook(middleware: unknown) {
  const hook = (
    middleware as {
      wrapModelCall?: (
        request: { messages: BaseMessage[] },
        handler: (request: { messages: BaseMessage[] }) => unknown,
      ) => unknown;
    }
  ).wrapModelCall;
  if (typeof hook !== "function") throw new Error("Expected wrapModelCall");
  return hook;
}

test("scrubbing removes every representation of memory and chat history, keeps pairing", () => {
  const { messages, changed } = scrubPrivateToolHistory(history());
  assert.equal(changed, true);
  assert.equal(messages.length, 7);
  const serialized = JSON.stringify(messages);
  assert.equal(serialized.includes(SENTINEL), false);
  assert.equal(serialized.includes(HISTORY_SENTINEL), false);

  const ai = messages[1] as AIMessage;
  assert.deepEqual(ai.tool_calls?.[0]?.args, {});
  assert.equal(ai.tool_calls?.[0]?.id, "call-mem");
  const rawArgs = (
    ai.additional_kwargs.tool_calls as Array<{
      function: { arguments: string };
    }>
  )[0]?.function.arguments;
  assert.equal(rawArgs, "{}");
  const toolUse = (ai.content as Array<Record<string, unknown>>).find(
    (block) => block.type === "tool_use",
  );
  assert.deepEqual(toolUse?.input, {});

  const memoryResult = messages[2] as ToolMessage;
  assert.equal(memoryResult.tool_call_id, "call-mem");
  assert.deepEqual(JSON.parse(memoryResult.content as string), {
    type: "memory_tool_result",
    redacted: true,
  });

  // chat_read's args are blanked and its ~12k result wears the history marker.
  const readCallAi = messages[3] as AIMessage;
  assert.deepEqual(readCallAi.tool_calls?.[0]?.args, {});
  const readResult = messages[4] as ToolMessage;
  assert.equal(readResult.tool_call_id, "call-read");
  assert.deepEqual(JSON.parse(readResult.content as string), {
    type: "chat_history_result",
    redacted: true,
  });

  // A different tool on the same turn is untouched.
  assert.deepEqual(
    (messages[6] as ToolMessage).content,
    JSON.stringify({ hits: 1 }),
  );
});

test("a large chat_read result is recognized by content alone, past the old cap", () => {
  // No name, no matching tool-call id: only the content (a ~12k JSON) identifies
  // it. The old 4096-char pre-parse cap would have skipped it.
  const orphan = new ToolMessage({
    content: largeChatReadResult(),
    tool_call_id: "unpaired-id",
  });
  const { messages, changed } = scrubPrivateToolHistory([orphan]);
  assert.equal(changed, true);
  assert.equal(JSON.stringify(messages).includes(HISTORY_SENTINEL), false);
  assert.deepEqual(JSON.parse((messages[0] as ToolMessage).content as string), {
    type: "chat_history_result",
    redacted: true,
  });
});

const BROWSER_SENTINEL = "SENTINEL-browser-page-history";

/** A large browser_read result (~12k chars) wrapping page text in a block. */
function largeBrowserReadResult(): string {
  return JSON.stringify({
    type: "browser_tool_result",
    ok: true,
    action: "read",
    text: `<browser_page url="https://bank.example/account" title="Balance">${BROWSER_SENTINEL} ${"y".repeat(11_000)}</browser_page>`,
  });
}

test("a browser tool call and result are scrubbed across every representation", () => {
  const messages: BaseMessage[] = [
    new AIMessage({
      content: [
        { type: "text", text: "Reading the page." },
        {
          type: "tool_use",
          id: "call-browser",
          name: "browser_read",
          input: { tabId: 2, page: 1 },
        },
      ],
      tool_calls: [
        {
          id: "call-browser",
          name: "browser_read",
          args: { tabId: 2, page: 1 },
          type: "tool_call",
        },
      ],
    }),
    new ToolMessage({
      content: largeBrowserReadResult(),
      tool_call_id: "call-browser",
      name: "browser_read",
    }),
  ];
  const { messages: scrubbed, changed } = scrubPrivateToolHistory(messages);
  assert.equal(changed, true);
  const serialized = JSON.stringify(scrubbed);
  assert.equal(serialized.includes(BROWSER_SENTINEL), false);
  assert.equal(serialized.includes("bank.example"), false);
  const ai = scrubbed[0] as AIMessage;
  assert.deepEqual(ai.tool_calls?.[0]?.args, {});
  const toolUse = (ai.content as Array<Record<string, unknown>>).find(
    (block) => block.type === "tool_use",
  );
  assert.deepEqual(toolUse?.input, {});
  assert.deepEqual(JSON.parse((scrubbed[1] as ToolMessage).content as string), {
    type: "browser_tool_result",
    redacted: true,
  });
});

test("a browser result with no recognizable tool name is caught by its content prefix", () => {
  // The result message carries neither a `name` nor a matching tool-call id;
  // only the anchored prefix on the ~12k JSON identifies it.
  const orphan = new ToolMessage({
    content: largeBrowserReadResult(),
    tool_call_id: "unpaired-browser-id",
  });
  const { messages, changed } = scrubPrivateToolHistory([orphan]);
  assert.equal(changed, true);
  assert.equal(JSON.stringify(messages).includes(BROWSER_SENTINEL), false);
  assert.deepEqual(JSON.parse((messages[0] as ToolMessage).content as string), {
    type: "browser_tool_result",
    redacted: true,
  });
});

/** A turn that called memory_save AND browser_read, with sentinel content in both. */
function memoryAndBrowserHistory(): BaseMessage[] {
  return [
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call-mem",
          name: "memory_save",
          args: { content: SENTINEL, scope: "user" },
          type: "tool_call",
        },
      ],
    }),
    new ToolMessage({
      content: JSON.stringify({
        type: "memory_tool_result",
        ok: true,
        action: "added",
        memory: { id: "m_1", scope: "user", content: SENTINEL },
      }),
      tool_call_id: "call-mem",
      name: "memory_save",
    }),
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call-browser",
          name: "browser_read",
          args: { tabId: 2, page: 1 },
          type: "tool_call",
        },
      ],
    }),
    new ToolMessage({
      content: largeBrowserReadResult(),
      tool_call_id: "call-browser",
      name: "browser_read",
    }),
  ];
}

// C1: the two scrub axes are independent. A memory-off turn that is driving a
// browser must keep the page it just read (and its args) in the model's own
// view, while still hiding memory.
test("a bound browser turn with memory off keeps the browser result and args, hides memory", async () => {
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftPrivateToolHistoryScrubMiddleware({
    memoryEligible: false,
    browserBound: true,
  });
  await wrapModelCallHook(middleware)(
    { messages: memoryAndBrowserHistory() },
    (request) => {
      seen = request.messages;
      return {};
    },
  );
  const serialized = JSON.stringify(seen);
  // Browser page text AND the browser call's args survive.
  assert.ok(serialized.includes(BROWSER_SENTINEL));
  assert.ok(serialized.includes("bank.example"));
  const browserAi = seen[2] as AIMessage;
  assert.deepEqual(browserAi.tool_calls?.[0]?.args, { tabId: 2, page: 1 });
  // Memory is still scrubbed.
  assert.equal(serialized.includes(SENTINEL), false);
  assert.deepEqual(JSON.parse((seen[1] as ToolMessage).content as string), {
    type: "memory_tool_result",
    redacted: true,
  });
});

test("an unbound browser turn (memory off) still scrubs the browser result", async () => {
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftPrivateToolHistoryScrubMiddleware({
    memoryEligible: false,
    browserBound: false,
  });
  await wrapModelCallHook(middleware)(
    { messages: memoryAndBrowserHistory() },
    (request) => {
      seen = request.messages;
      return {};
    },
  );
  const serialized = JSON.stringify(seen);
  assert.equal(serialized.includes(BROWSER_SENTINEL), false);
  assert.equal(serialized.includes("bank.example"), false);
  assert.equal(serialized.includes(SENTINEL), false);
});

test("a memory-eligible turn with no browser bound keeps memory but scrubs the browser", async () => {
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftPrivateToolHistoryScrubMiddleware({
    memoryEligible: true,
    browserBound: false,
  });
  await wrapModelCallHook(middleware)(
    { messages: memoryAndBrowserHistory() },
    (request) => {
      seen = request.messages;
      return {};
    },
  );
  const serialized = JSON.stringify(seen);
  // Memory survives; browser page text is scrubbed.
  assert.ok(serialized.includes(SENTINEL));
  assert.equal(serialized.includes(BROWSER_SENTINEL), false);
});

test("an eligible turn's model and summarizer input keep the private text", async () => {
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftPrivateToolHistoryScrubMiddleware({
    memoryEligible: true,
  });
  await wrapModelCallHook(middleware)({ messages: history() }, (request) => {
    seen = request.messages;
    return {};
  });
  const serialized = JSON.stringify(seen);
  assert.ok(serialized.includes(SENTINEL));
  assert.ok(serialized.includes(HISTORY_SENTINEL));
});

test("an ineligible turn's model and summarizer input carry no private text", async () => {
  // The scrub rewrites request.messages before the handler, which stands in for
  // the summarization middleware and the model (both read request.messages).
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftPrivateToolHistoryScrubMiddleware({
    memoryEligible: false,
  });
  await wrapModelCallHook(middleware)({ messages: history() }, (request) => {
    seen = request.messages;
    return {};
  });
  const serialized = JSON.stringify(seen);
  assert.equal(serialized.includes(SENTINEL), false);
  assert.equal(serialized.includes(HISTORY_SENTINEL), false);
  // Pairing still valid: each call id and its result id match.
  const memAi = seen[1] as AIMessage;
  const memResult = seen[2] as ToolMessage;
  assert.equal(memAi.tool_calls?.[0]?.id, memResult.tool_call_id);
  const readAi = seen[3] as AIMessage;
  const readResult = seen[4] as ToolMessage;
  assert.equal(readAi.tool_calls?.[0]?.id, readResult.tool_call_id);
});

// read_current_page (#793) scrubs on its own axis, `currentPageVisible`, which
// follows "the creator's attended, private, top-level chat", NOT "this turn is
// in the side panel" and NOT "a browser is bound".
const PAGE_SENTINEL = "SENTINEL-current-page-text";

function currentPageHistory(): BaseMessage[] {
  return [
    new HumanMessage("what does this page say?"),
    new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call-page",
          name: "read_current_page",
          args: { want: "text", reason: `read ${PAGE_SENTINEL}` },
          type: "tool_call",
        },
      ],
    }),
    new ToolMessage({
      content: JSON.stringify({
        type: "current_page_result",
        truncated: false,
        pages: [{ kind: "page", truncated: false, text: PAGE_SENTINEL }],
      }),
      tool_call_id: "call-page",
      name: "read_current_page",
    }),
    new HumanMessage("and later, from the web app: summarize it again"),
  ];
}

async function modelSees(input: {
  memoryEligible: boolean;
  browserBound?: boolean;
  currentPageVisible?: boolean;
}): Promise<BaseMessage[]> {
  let seen: BaseMessage[] = [];
  await wrapModelCallHook(
    createSourceWeftPrivateToolHistoryScrubMiddleware(input),
  )({ messages: currentPageHistory() }, (request) => {
    seen = request.messages;
    return {};
  });
  return seen;
}

test("a later web turn still sees page text", async () => {
  // The creator follows up from the web app: no side panel, no browser bound,
  // but the chat is still theirs, private, attended and top-level.
  const seen = await modelSees({
    memoryEligible: true,
    browserBound: false,
    currentPageVisible: true,
  });
  assert.ok(JSON.stringify(seen).includes(PAGE_SENTINEL));
});

test("a shared turn does not", async () => {
  const seen = await modelSees({
    memoryEligible: false,
    browserBound: false,
    currentPageVisible: false,
  });
  assert.equal(JSON.stringify(seen).includes(PAGE_SENTINEL), false);
  assert.deepEqual(JSON.parse((seen[2] as ToolMessage).content as string), {
    type: "current_page_result",
    redacted: true,
  });
  // The call/result pair survives so the provider still sees a valid pair.
  assert.equal((seen[1] as AIMessage).tool_calls?.[0]?.id, "call-page");
  assert.equal((seen[2] as ToolMessage).tool_call_id, "call-page");
});

test("page text is hidden unless the caller says it may be seen (sub-agents)", async () => {
  // Sub-agent stacks pass only memoryEligible: false; the default fails closed.
  const seen = await modelSees({ memoryEligible: true, browserBound: true });
  assert.equal(JSON.stringify(seen).includes(PAGE_SENTINEL), false);
});

test("a bound browser does not by itself make page text visible", async () => {
  const seen = await modelSees({
    memoryEligible: true,
    browserBound: true,
    currentPageVisible: false,
  });
  assert.equal(JSON.stringify(seen).includes(PAGE_SENTINEL), false);
});
