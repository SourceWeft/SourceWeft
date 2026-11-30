import assert from "node:assert/strict";
import { test } from "vitest";
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  createSourceWeftMemoryHistoryScrubMiddleware,
  scrubMemoryToolHistory,
} from "./history-sanitizer";

const SENTINEL = "SENTINEL-memory-history";

/** A turn that called memory_save then an ordinary tool, with results. */
function history(): BaseMessage[] {
  return [
    new HumanMessage("remember I like dark mode"),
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

test("scrubbing removes every representation of the memory, keeps pairing", () => {
  const { messages, changed } = scrubMemoryToolHistory(history());
  assert.equal(changed, true);
  assert.equal(messages.length, 5);
  assert.equal(JSON.stringify(messages).includes(SENTINEL), false);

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

  const result = messages[2] as ToolMessage;
  assert.equal(result.tool_call_id, "call-mem");
  assert.deepEqual(JSON.parse(result.content as string), {
    type: "memory_tool_result",
    redacted: true,
  });

  // A different tool on the same turn is untouched.
  assert.deepEqual(
    (messages[4] as ToolMessage).content,
    JSON.stringify({ hits: 1 }),
  );
});

test("an eligible turn's model and summarizer input keep the memory", async () => {
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftMemoryHistoryScrubMiddleware({
    memoryEligible: true,
  });
  await wrapModelCallHook(middleware)({ messages: history() }, (request) => {
    seen = request.messages;
    return {};
  });
  assert.ok(JSON.stringify(seen).includes(SENTINEL));
});

test("an ineligible turn's model and summarizer input carry no memory", async () => {
  // The scrub rewrites request.messages before the handler, which stands in for
  // the summarization middleware and the model (both read request.messages).
  let seen: BaseMessage[] = [];
  const middleware = createSourceWeftMemoryHistoryScrubMiddleware({
    memoryEligible: false,
  });
  await wrapModelCallHook(middleware)({ messages: history() }, (request) => {
    seen = request.messages;
    return {};
  });
  assert.equal(JSON.stringify(seen).includes(SENTINEL), false);
  // Pairing still valid: the call id and its result id match.
  const ai = seen[1] as AIMessage;
  const result = seen[2] as ToolMessage;
  assert.equal(ai.tool_calls?.[0]?.id, result.tool_call_id);
});
