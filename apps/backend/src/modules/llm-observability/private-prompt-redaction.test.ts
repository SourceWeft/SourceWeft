import assert from "node:assert/strict";
import { beforeEach, describe, test, vi } from "vitest";
import { redactPrivatePromptBlocks } from "../../shared/model-gateway/private-prompt-blocks";
import { buildAgentRuntimeContext } from "../threads/agent/prompts/agent-runtime-context";
import { buildRuntimeSystemPrompt } from "../threads/agent/prompts";
import { buildOnScreenPrompt } from "@sourceweft/on-screen-context";

// Every row and column the writer would persist.
const written = vi.hoisted(() => [] as unknown[]);

vi.mock("@sourceweft/db", () => {
  const record = async (values: unknown) => {
    written.push(values);
  };
  const rows = async () => [];
  return {
    db: {
      insert: () => ({ values: record }),
      update: () => ({
        set: (values: unknown) => {
          written.push(values);
          return { where: () => ({ returning: rows }) };
        },
      }),
      select: () => ({ from: () => ({ where: () => ({ limit: rows }) }) }),
    },
    llmAuditAccessLogs: {},
    llmGenerations: {},
    llmSpans: {},
    llmTraces: {},
  };
});
vi.mock("../workspace", () => ({
  workspaceService: { findWorkspaceInOrganization: async () => ({}) },
}));

const writer = await import("./writer");
const { createLlmObservabilitySink } = await import("./sink");
const { applyPayloadPolicy } = await import("./payload-policy");

const SENTINEL = "SENTINEL-private-memory-7f3a";
const MODES = ["preview", "full", "metadata_only"] as const;
const scope = { teamId: "team_1", workspaceId: "workspace_1" };

function systemPrompt(content = SENTINEL) {
  return buildRuntimeSystemPrompt(
    buildAgentRuntimeContext({
      timezone: "UTC",
      userMemories: [{ id: "mem_1", scope: "user", content }],
    }),
    { chatBasePrompt: false },
  );
}

/** The prompt in each shape a payload may carry it. */
function promptShapes() {
  const prompt = systemPrompt();
  return {
    string: prompt,
    contentParts: [{ type: "text", text: prompt }],
    serializedMessages: [
      { lc: 1, type: "constructor", kwargs: { content: prompt } },
    ],
    jsonText: JSON.stringify({ role: "system", content: prompt }),
    doubleJsonText: JSON.stringify(JSON.stringify({ content: prompt })),
    unicodeEscapedJson: JSON.stringify({ content: prompt })
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e"),
    escapedSlashJson: JSON.stringify({ content: prompt }).replaceAll(
      "</",
      "<\\/",
    ),
    // Cut off after the content, before the closing tag.
    truncated: prompt.slice(0, prompt.indexOf(SENTINEL) + SENTINEL.length),
  };
}

function everythingWritten() {
  assert.ok(written.length > 0);
  return JSON.stringify(written);
}

beforeEach(() => {
  written.length = 0;
  // The shared test setup turns observability writes off.
  vi.stubEnv("LLM_OBSERVABILITY_WRITES_DISABLED", "0");
});

describe("the redaction itself", () => {
  test("replaces only the block's content, in every shape", () => {
    for (const [name, shape] of Object.entries(promptShapes())) {
      const text =
        typeof shape === "string" ? shape : JSON.stringify(shape, null, 0);
      const redacted = redactPrivatePromptBlocks(text);
      assert.equal(redacted.includes(SENTINEL), false, name);
      assert.ok(redacted.includes("<user_memory>[REDACTED]"), name);
      assert.ok(redacted.includes("Current date:"), name);
      assert.equal(redactPrivatePromptBlocks(redacted), redacted, name);
    }
  });

  test("keeps the text around the block and leaves a mere mention alone", () => {
    assert.equal(
      redactPrivatePromptBlocks(
        "a\n<user_memory>\nx\n</user_memory>\nb\n<user_memory>\ny\n</user_memory>\nc",
      ),
      "a\n<user_memory>[REDACTED]</user_memory>\nb\n<user_memory>[REDACTED]</user_memory>\nc",
    );
    const mention = "Protected blocks: <user_memory>, <team_memory>.\nRest.";
    assert.equal(redactPrivatePromptBlocks(mention), mention);
  });

  test("hashes and lengths do not depend on the memory content", () => {
    for (const mode of MODES) {
      assert.deepEqual(
        applyPayloadPolicy({ value: systemPrompt("one"), mode }),
        applyPayloadPolicy({ value: systemPrompt("another, longer"), mode }),
      );
    }
  });
});

describe("what the writer persists", () => {
  for (const payloadMode of MODES) {
    test(`carries no memory content in ${payloadMode} mode`, async () => {
      for (const shape of Object.values(promptShapes())) {
        const payload = { messages: [{ role: "system", content: shape }] };
        const text = typeof shape === "string" ? shape : JSON.stringify(shape);
        const ids = { ...scope, traceId: "trace_1", spanId: "span_1" };
        const common = { ...ids, payloadMode, metadata: { echoed: shape } };
        const times = { startedAt: new Date(), endedAt: new Date() };
        const failure = { errorCode: "x", errorMessage: `bad: ${text}` };

        await writer.startTrace({
          ...common,
          name: "t",
          input: payload,
        });
        await writer.endTrace({
          ...common,
          ...failure,
          status: "error",
          output: payload,
        });
        await writer.startSpan({
          ...common,
          name: "s",
          kind: "system",
          operation: "op",
          input: payload,
        });
        await writer.endSpan({
          ...common,
          ...failure,
          status: "error",
          output: payload,
        });
        await writer.startGeneration({
          ...common,
          operation: "chat.stream",
          input: payload,
          providerRequest: payload,
          modelParameters: { instructions: shape },
        });
        await writer.endGeneration({
          ...common,
          output: payload,
          outputText: text,
          reasoningText: text,
          providerFields: payload,
          providerResponse: payload,
        });
        await writer.recordGenerationError({
          ...common,
          ...failure,
          providerFields: payload,
          providerResponse: payload,
        });
        await writer.recordGenerationError({
          ...common,
          error: new Error(text),
        });
        await writer.recordCompletedGeneration({
          ...scope,
          ...times,
          ...failure,
          operation: "chat",
          success: false,
          metadata: { echoed: shape },
        });
        await writer.recordCompletedSpan({
          ...scope,
          ...times,
          ...failure,
          spanId: "span_1",
          name: "s",
          kind: "system",
          operation: "op",
          status: "error",
          metadata: { echoed: shape },
        });
        await writer.recordAuditAccess({
          ...scope,
          targetType: "trace",
          targetId: "trace_1",
          action: "view",
          metadata: { echoed: shape },
        } as never);
      }

      const all = everythingWritten();
      assert.equal(written.length, 11 * Object.keys(promptShapes()).length);
      assert.equal(all.includes(SENTINEL), false);
    });
  }
});

// The gateway cuts its own previews before the sink sees them; that is covered
// in packages/model-gateway/tests/private-prompt-redaction.test.ts.
test("the sink stores no memory from a generation event handed to it whole", async () => {
  await createLlmObservabilitySink().onGenerationStart!({
    traceId: "trace_1",
    spanId: "span_1",
    operation: "chat.stream",
    startedAt: new Date().toISOString(),
    modelAlias: "test",
    input: { messages: [{ role: "system", content: promptShapes() }] },
    attributes: { ...scope, echoed: systemPrompt() },
  } as never);

  assert.equal(everythingWritten().includes(SENTINEL), false);
  assert.ok(everythingWritten().includes("[REDACTED]"));
});

describe("the side-panel page title", () => {
  const TITLE = "SENTINEL-page-title-Divorce-lawyer";
  // A short prompt puts the title inside the preview window: only the rule
  // keeps it out (design 5.8), not the length of what comes before it.
  const shortPrompt = [
    "Be brief.",
    ...buildOnScreenPrompt({
      viewing: null,
      sidePanel: {
        canRead: ["text"],
        toolBound: true,
        browser: "unavailable",
        pageTitle: TITLE,
      },
    }),
  ].join("\n");

  test("is redacted from every payload mode", () => {
    assert.ok(shortPrompt.indexOf(TITLE) < 4_000);
    for (const mode of MODES) {
      const stored = JSON.stringify(
        applyPayloadPolicy({
          value: { messages: [{ role: "system", content: shortPrompt }] },
          mode,
        }),
      );
      assert.equal(stored.includes(TITLE), false, mode);
    }
  });

  test("never reaches what the writer persists", async () => {
    await writer.startSpan({
      ...scope,
      traceId: "trace_1",
      spanId: "span_1",
      payloadMode: "preview",
      name: "s",
      kind: "system",
      operation: "op",
      input: { messages: [{ role: "system", content: shortPrompt }] },
    });
    assert.equal(everythingWritten().includes(TITLE), false);
    assert.ok(everythingWritten().includes("<side_panel>"));
  });
});
