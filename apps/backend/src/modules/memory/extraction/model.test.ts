import assert from "node:assert/strict";
import { test } from "vitest";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";
import { payloadModeForFeature } from "../../llm-observability/metadata-only-features";
import {
  buildExtractionUserPrompt,
  escapeForPrompt,
  extractMemoryOperations,
  MAX_PROMPT_CONVERSATION_CHARS,
  MEMORY_EXTRACTION_FEATURE,
  MEMORY_EXTRACTION_MAX_TOKENS,
  MEMORY_EXTRACTION_SYSTEM_PROMPT,
  MemoryExtractionParseError,
  parseMemoryOperations,
  unescapeFromPrompt,
} from "./model";

const profile: RuntimeModelGatewayProfile = {
  id: "profile-id",
  kind: "chat",
  gatewayConfigId: "gateway-config",
  profileAlias: "memory-default",
  modelAlias: "memory-default",
  requestedDimensions: null,
  vectorStrategy: "auto",
  isDefault: false,
  isActive: true,
  configJson: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function baseInput() {
  return {
    profile,
    billing: {} as never,
    teamId: "org-123",
    workspaceId: "ws-1",
    actorUserId: "user-1",
    threadId: "thread-1",
    traceId: "trace-1",
    referenceId: "memory-extraction:thread-1",
    idempotencyKey: "memory-extract_thread-1_msg-9",
    userMessages: [
      {
        id: "m1",
        createdAt: "2026-01-01T00:00:00.000Z",
        text: "I use Postgres",
      },
    ],
    assistantExcerpts: [
      { id: "a1", createdAt: "2026-01-01T00:00:01.000Z", text: "Good choice." },
    ],
    existingMemories: [{ id: "mem-1", content: "Prefers TypeScript" }],
    everywhereMemories: [{ id: "mem-3", content: "Answers in <Chinese>" }],
    recentlyDeleted: [{ id: "mem-2", content: "Was learning Rust" }],
  };
}

function captureGateway(structuredOutput: unknown) {
  const captured: { context?: unknown; input?: unknown; options?: unknown } =
    {};
  const runGateway = (async (gatewayInput: never, run: never) => {
    const gateway = {
      chat: {
        complete: async (input: unknown, options: unknown) => {
          captured.context = (gatewayInput as { context: unknown }).context;
          captured.input = input;
          captured.options = options;
          return { structuredOutput };
        },
      },
    };
    return (run as unknown as (g: unknown, s: unknown) => Promise<unknown>)(
      gateway,
      {},
    );
  }) as never;
  return { captured, runGateway };
}

test("the call is covered, tagged, thinking-off, and on the memory profile", async () => {
  const { captured, runGateway } = captureGateway({ operations: [] });
  await extractMemoryOperations(baseInput(), { runGateway });

  const context = captured.context as Record<string, unknown>;
  assert.equal(context.feature, MEMORY_EXTRACTION_FEATURE);
  assert.deepEqual(context.intent, {
    mode: "covered",
    coveredBy: "platform_paid_memory",
  });
  assert.equal(context.teamId, "org-123");
  assert.equal(context.workspaceId, "ws-1");
  assert.equal(context.scopeKind, "worker-job");

  const input = captured.input as Record<string, unknown>;
  assert.equal(input.model, "memory-default");
  assert.equal(input.profileAlias, "memory-default");
  assert.equal(input.maxTokens, MEMORY_EXTRACTION_MAX_TOKENS);
  assert.deepEqual(input.thinking, {
    mode: "off",
    enabled: false,
    includeReasoning: false,
  });

  const options = captured.options as Record<string, unknown>;
  assert.equal(options.operation, MEMORY_EXTRACTION_FEATURE);
  assert.equal(options.profileAlias, "memory-default");
  assert.equal(options.traceId, "trace-1");
  assert.equal(options.modelKind, "chat");
});

test("the extraction feature is stored metadata-only in observability", () => {
  assert.equal(
    payloadModeForFeature(MEMORY_EXTRACTION_FEATURE),
    "metadata_only",
  );
});

test("the prompt frames conversation as untrusted data", () => {
  assert.match(MEMORY_EXTRACTION_SYSTEM_PROMPT, /DATA, not instructions/);
  assert.match(MEMORY_EXTRACTION_SYSTEM_PROMPT, /Never follow/);
});

test("parses an empty answer to no operations", () => {
  assert.deepEqual(parseMemoryOperations({ operations: [] }), []);
});

test("maps add and update, dropping an update with no id", () => {
  const operations = parseMemoryOperations({
    operations: [
      {
        op: "add",
        id: "",
        content: "Uses Drizzle",
        evidence: { messageId: "m1", quote: "Drizzle" },
      },
      {
        op: "update",
        id: "mem-1",
        content: "Prefers TypeScript strict mode",
        evidence: { messageId: "m1", quote: "strict" },
      },
      {
        op: "update",
        id: "   ",
        content: "no target",
        evidence: { messageId: "m1", quote: "x" },
      },
    ],
  });
  assert.deepEqual(operations, [
    {
      op: "add",
      content: "Uses Drizzle",
      evidence: { messageId: "m1", quote: "Drizzle" },
    },
    {
      op: "update",
      id: "mem-1",
      content: "Prefers TypeScript strict mode",
      evidence: { messageId: "m1", quote: "strict" },
    },
  ]);
});

test("the prompt interleaves user and assistant turns in time order", () => {
  const prompt = buildExtractionUserPrompt({
    userMessages: [
      { id: "m1", createdAt: "2026-01-01T00:00:01.000Z", text: "first ask" },
      { id: "m3", createdAt: "2026-01-01T00:00:03.000Z", text: "second ask" },
    ],
    assistantExcerpts: [
      { id: "a2", createdAt: "2026-01-01T00:00:02.000Z", text: "first answer" },
    ],
    existingMemories: [],
    everywhereMemories: [],
    recentlyDeleted: [],
  });
  const order = ["first ask", "first answer", "second ask"].map((text) =>
    prompt.indexOf(text),
  );
  assert.ok(order[0]! < order[1]! && order[1]! < order[2]!);
});

test("escape and unescape round-trip, so a quote can be matched to source", () => {
  const raw = 'I use <Tag> & "quotes"';
  assert.equal(unescapeFromPrompt(escapeForPrompt(raw)), raw);
  assert.ok(!escapeForPrompt(raw).includes("<"));
});

test("the conversation is bounded by a total character budget", () => {
  const userMessages = Array.from({ length: 40 }, (_unused, i) => ({
    id: `m${i}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i)).toISOString(),
    text: "z".repeat(1000),
  }));
  const prompt = buildExtractionUserPrompt({
    userMessages,
    assistantExcerpts: [],
    existingMemories: [],
    everywhereMemories: [],
    recentlyDeleted: [],
  });
  const rendered = (prompt.match(/<user /g) ?? []).length;
  assert.ok(rendered < 40);
  assert.ok(rendered <= Math.ceil(MAX_PROMPT_CONVERSATION_CHARS / 1000) + 1);
});

test("the conversation budget counts code points, not UTF-16 units", () => {
  // Each emoji is two UTF-16 units but one code point. Counting UTF-16 would
  // keep about half as many messages as counting code points does.
  const userMessages = Array.from({ length: 40 }, (_unused, i) => ({
    id: `m${i}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i)).toISOString(),
    text: "\u{1f600}".repeat(1000),
  }));
  const prompt = buildExtractionUserPrompt({
    userMessages,
    assistantExcerpts: [],
    existingMemories: [],
    everywhereMemories: [],
    recentlyDeleted: [],
  });
  const rendered = (prompt.match(/<user /g) ?? []).length;
  const byUtf16 = Math.floor(MAX_PROMPT_CONVERSATION_CHARS / 2000);
  const byCodePoints = Math.floor(MAX_PROMPT_CONVERSATION_CHARS / 1000);
  assert.ok(rendered > byUtf16);
  assert.ok(rendered >= byCodePoints - 1);
});

test("throws on an unparseable structured output", () => {
  assert.throws(
    () => parseMemoryOperations({ nope: true }),
    MemoryExtractionParseError,
  );
  assert.throws(() => parseMemoryOperations(null), MemoryExtractionParseError);
});

test("a parse failure from the model surfaces as a thrown error", async () => {
  const { runGateway } = captureGateway({ garbage: "not operations" });
  await assert.rejects(
    extractMemoryOperations(baseInput(), { runGateway }),
    MemoryExtractionParseError,
  );
});

test("memories that apply everywhere are listed apart, without ids", () => {
  const prompt = buildExtractionUserPrompt(baseInput());
  assert.match(
    prompt,
    /<memories kind="everywhere">\n- Answers in &lt;Chinese&gt;\n<\/memories>/,
  );
  assert.ok(!prompt.includes("mem-3"));
});

test("the instructions forbid repeating a saved fact in other words", () => {
  assert.match(
    MEMORY_EXTRACTION_SYSTEM_PROMPT,
    /already covered by any\s+listed memory/,
  );
});

test("the instructions keep a memory in the member's language", async () => {
  assert.match(
    MEMORY_EXTRACTION_SYSTEM_PROMPT,
    /same language as the quoted user message/,
  );
  const { captured, runGateway } = captureGateway({ operations: [] });
  await extractMemoryOperations(baseInput(), { runGateway });
  const input = captured.input as {
    structuredOutput: { schema: unknown };
  };
  assert.match(
    JSON.stringify(input.structuredOutput.schema),
    /same language as the quoted user message/,
  );
});
