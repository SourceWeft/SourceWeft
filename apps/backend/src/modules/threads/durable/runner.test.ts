import { ToolCallLimitExceededError } from "langchain";
import assert from "node:assert/strict";
import { test } from "vitest";
import { ContentError } from "../../content/errors";
import { BillingAdmissionError } from "../../../shared/model-gateway/billing/admission";
import { toObservationError } from "../stream/observability";
import { SANDBOX_EXECUTE_TOOL_CALL_ID_REQUIRED } from "../turn/sandbox-execute-error";
import type { ChatThreadRunRecord } from "./types";
import { persistTerminalFailure, testExports } from "./runner";
import { beginReasoningRun, projectReasoning } from "../turn/reasoning-state";
import type { ChatRunSnapshot } from "./types";
import {
  buildAssistantMessageConfirmationMetadata,
  buildAssistantMessageSnapshotMetadata,
} from "./assistant-message-metadata";
import { toToolCallTrace } from "./snapshot";
import { normalizeTraceParts } from "../turn/trace-parts";
import { parseSseData } from "../../../test/thread-stream-fixtures";

function createRun(
  input: Partial<ChatThreadRunRecord> = {},
): ChatThreadRunRecord {
  const now = new Date(0).toISOString();
  return {
    id: "run-1",
    teamId: "team-1",
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    userMessageId: "user-message-1",
    assistantMessageId: "assistant-message-1",
    idempotencyKey: "sourceweft-web-run:run-1",
    mode: "send",
    jobId: "job-1",
    streamKey: "chat-run-events:run-1",
    status: "running",
    eventOffset: 0,
    requestJson: {},
    snapshotJson: {},
    errorCode: null,
    errorMessage: null,
    startedAt: now,
    heartbeatAt: now,
    finishedAt: null,
    consumedCredits: null,
    createdAt: now,
    updatedAt: now,
    ...input,
  };
}

test("all durable snapshot writers preserve one copy across approval, resume, and failure", () => {
  let metadata: Record<string, unknown> = projectReasoning({
    run: beginReasoningRun({ runId: "prior", continuation: false }),
    text: "prior reasoning",
    terminal: true,
  });
  const run = createRun({ mode: "resume" });
  let snapshot: ChatRunSnapshot = {
    reasoningRun: beginReasoningRun({
      runId: run.id,
      continuation: true,
      metadata,
    }),
    assistantContent: "",
  };
  let current = "";
  for (let i = 0; i < 738; i++) {
    const delta = i === 0 ? "completed segment ".repeat(1000) : "next ";
    current += delta;
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type: "reasoning",
      reasoning: delta,
    });
    metadata = testExports.buildSnapshotMetadata({
      currentMetadata: metadata,
      run,
      snapshot,
    });
    assert.equal(metadata.reasoning, `prior reasoning\n${current}`);
  }
  for (const status of [
    "waiting_for_approval",
    "completed",
    "failed",
    "cancelled",
  ] as const) {
    const terminalRun = { ...run, status };
    const approval = buildAssistantMessageConfirmationMetadata({
      currentMetadata: metadata,
      run: terminalRun,
      snapshot,
    });
    const terminal = buildAssistantMessageSnapshotMetadata({
      currentMetadata: approval,
      run: terminalRun,
      snapshot,
    });
    assert.equal(terminal.reasoning, `prior reasoning\n${current}`);
    assert.equal(
      (terminal.reasoningWrite as { terminal: boolean }).terminal,
      true,
    );
  }
});

test("a bound browser run survives an approval or ask-user pause and ends only on a real finish", () => {
  const { browserRunEndsOnOutcome } = testExports;
  // An approval pause commits as waiting_for_approval — the browser stays.
  assert.equal(
    browserRunEndsOnOutcome({
      terminalStatus: "waiting_for_approval",
      finishReason: "tool_confirmation_requested",
    }),
    false,
  );
  // An ask-user question commits as a COMPLETED run; the status alone looks
  // ended, but the finish reason marks it as parked on the user. The pre-fix
  // logic (`waiting_for_approval ? paused : ended`) ended the browser here.
  // Both the normal commit path and the post-commit failure path (the catch
  // branch, which runs when a step such as Redis delivery throws after the
  // commit landed) reuse this one decision, so a throw after an ask-user commit
  // no longer ends the browser.
  assert.equal(
    browserRunEndsOnOutcome({
      terminalStatus: "completed",
      finishReason: "user_question_requested",
    }),
    false,
  );
  // A genuine terminal state ends the browser run, whatever the finish reason.
  for (const terminalStatus of ["completed", "failed", "cancelled"] as const) {
    assert.equal(
      browserRunEndsOnOutcome({ terminalStatus, finishReason: "stop" }),
      true,
    );
    assert.equal(
      browserRunEndsOnOutcome({ terminalStatus, finishReason: undefined }),
      true,
    );
  }
});

test("progress snapshots preserve committed accounting even when the snapshot is absent or stale", () => {
  const settled = { id: "settled", consumedCredits: 23 };
  const metadata = {
    meteredLlmCalls: [settled],
    meteredLlmCreditsConsumed: 23,
    usage: { totalTokens: 110 },
    billingSkipped: false,
  };
  for (const calls of [
    undefined,
    [],
    [{ id: "older-run", consumedCredits: 1 }],
  ]) {
    const actual = testExports.buildSnapshotMetadata({
      currentMetadata: metadata,
      run: createRun(),
      snapshot: {
        meteredLlmCalls: calls as never,
        traceEvents: [{ id: "last-tool", type: "tool-call" }],
      },
    });
    assert.deepEqual(actual.meteredLlmCalls, [settled]);
    assert.equal(actual.meteredLlmCreditsConsumed, 23);
    assert.deepEqual(actual.usage, metadata.usage);
    assert.ok(Array.isArray(actual.traceEvents));
    assert.equal(actual.traceEvents.length, 1);
  }
  const unknown = testExports.buildSnapshotMetadata({
    run: createRun(),
    snapshot: {},
  });
  assert.equal("meteredLlmCalls" in unknown, false);
  assert.equal("meteredLlmCreditsConsumed" in unknown, false);
});

test("finalized results replace snapshot accounting once without inheriting another run", () => {
  const calls = [{ id: "new-run-call", consumedCredits: 2 }];
  const result = {
    assistantMessage: {
      metadata: {
        meteredLlmCalls: calls,
        meteredLlmCreditsConsumed: 2,
        usage: { totalTokens: 5 },
      },
    },
    billing: { consumedCredits: 2 },
  } as never;
  const next = testExports.snapshotWithFinalizedResult(
    { meteredLlmCalls: [{ id: "old-call", consumedCredits: 9 }] as never },
    result,
  );
  // The per-call list lives on the messages row only; an inherited list from
  // an older snapshot is dropped rather than kept.
  assert.equal(next.meteredLlmCalls, undefined);
  assert.equal(next.meteredLlmCreditsConsumed, 2);
  assert.deepEqual(next.usage, { totalTokens: 5 });
  assert.deepEqual(testExports.snapshotWithFinalizedResult(next, result), next);
  const missing = testExports.snapshotWithFinalizedResult(next, {
    assistantMessage: { metadata: {} },
    billing: { consumedCredits: 0 },
  } as never);
  assert.equal(missing.meteredLlmCalls, undefined);
  assert.equal(missing.usage, undefined);
});

test("a paused turn's finalized retrieval keeps the streamed citations", () => {
  const registry = [{ citation: "c1" }, { citation: "c2" }];
  const result = {
    assistantMessage: { metadata: {} },
    billing: { consumedCredits: 0 },
    retrieval: {
      embeddingProfileId: "profile-1",
      vectorStrategy: "ann_hnsw",
      annIndexUsed: "idx",
      citations: [],
      availableCitations: registry,
    },
  } as never;
  const expected = {
    embeddingProfileId: "profile-1",
    vectorStrategy: "ann_hnsw",
    annIndexUsed: "idx",
    citations: registry,
    availableCitations: registry,
  };

  // A paused turn emits no closing citations event, so the registry streamed
  // as `citations` stays what its message projects, as before retrieval had
  // one location. Older rows streamed it to the top level.
  for (const streamed of [
    { retrieval: { citations: registry, availableCitations: registry } },
    { citations: registry, availableCitations: registry } as ChatRunSnapshot,
  ]) {
    const next = testExports.snapshotWithFinalizedResult(streamed, result);
    assert.deepEqual(next.retrieval, expected);
    assert.equal(next.citations, undefined);
    assert.equal(next.availableCitations, undefined);
    assert.deepEqual(
      testExports.buildSnapshotMetadata({
        run: createRun({ status: "waiting_for_approval" }),
        snapshot: { ...next, finishReason: "tool_confirmation_requested" },
      }).retrieval,
      expected,
    );
  }
  // Without streamed citations the finalizer's retrieval stands.
  assert.deepEqual(
    testExports.snapshotWithFinalizedResult({}, result).retrieval,
    (result as { retrieval: unknown }).retrieval,
  );
});

test("terminal failure commits the run before emitting error and finish", async () => {
  const order: string[] = [];
  const appendedPayloads: string[] = [];
  let finishedUserMessageId: string | null | undefined;
  const run = createRun({ assistantMessageId: null });

  await persistTerminalFailure({
    run,
    status: "failed",
    assistantMessageId: null,
    findRunById: async () => run,
    snapshot: {
      errorCode: "CHAT_RUN_FAILED",
      errorMessage: "Model failed",
    },
    contentError: new ContentError(500, "CHAT_RUN_FAILED", "Model failed"),
    appendRunEvent: async (input) => {
      order.push(`append:${parseSseData(input.payload).type}`);
      appendedPayloads.push(input.payload);
    },
    finishRun: async (input) => {
      order.push("finish-run");
      finishedUserMessageId = input.userMessageId;
      return { ...run, status: "failed" };
    },
  });

  assert.deepEqual(order, ["finish-run", "append:error", "append:finish"]);
  assert.equal(finishedUserMessageId, "user-message-1");
  assert.deepEqual(appendedPayloads.map(parseSseData), [
    {
      type: "error",
      code: "CHAT_RUN_FAILED",
      error: "Model failed",
      userMessageId: "user-message-1",
    },
    { type: "finish" },
  ]);
});

test("a failed terminal CAS returns the durable winner without emitting speculative failure", async () => {
  const run = createRun({ assistantMessageId: null });
  const completed = { ...run, status: "completed" as const };
  let appended = 0;
  let reads = 0;
  const result = await persistTerminalFailure({
    run,
    status: "failed",
    assistantMessageId: null,
    snapshot: {},
    contentError: new ContentError(
      500,
      "CHAT_RUN_FAILED",
      "late worker failure",
    ),
    finishRun: async () => null,
    findRunById: async () => (++reads === 1 ? run : completed),
    appendRunEvent: async () => {
      appended += 1;
    },
  });
  assert.equal(result, completed);
  assert.equal(appended, 0);
});

test("durable send and edit runs use stable internal message ids", () => {
  const send = createRun({ id: "run-send", mode: "send" });
  const edit = createRun({ id: "run-edit", mode: "edit" });
  const resume = createRun({ id: "run-resume", mode: "resume" });

  assert.deepEqual(
    testExports.requestWithDurableMessageOverrides({
      run: send,
      request: { content: "hello" } as never,
    }),
    {
      content: "hello",
      userMessageIdOverride: "run-user-run-send",
      assistantMessageIdOverride: "run-assistant-run-send",
    },
  );
  assert.deepEqual(
    testExports.requestWithDurableMessageOverrides({
      run: edit,
      request: { content: "edited" } as never,
    }),
    {
      content: "edited",
      userMessageIdOverride: "run-user-run-edit",
      assistantMessageIdOverride: "run-assistant-run-edit",
    },
  );
  assert.deepEqual(
    testExports.requestWithDurableMessageOverrides({
      run: resume,
      request: { content: "resume" } as never,
    }),
    { content: "resume" },
  );
});

test("terminal message resolution keeps database-bound references without candidate lookups", async () => {
  const run = createRun();
  assert.deepEqual(
    await testExports.resolvePersistedTerminalMessageIds({
      run,
      assistantMessageId: "untrusted-id",
      findMessage: async () => {
        throw new Error("bound references need no lookup");
      },
    }),
    {
      userMessageId: run.userMessageId,
      assistantMessageId: run.assistantMessageId,
    },
  );
});

for (const mode of ["send", "edit", "resume", "refresh"] as const) {
  test(`terminal ${mode} failure never invents a user message reference`, async () => {
    const run = createRun({
      mode,
      userMessageId: null,
      assistantMessageId: null,
    });
    const lookedUp: string[] = [];
    const ids = await testExports.resolvePersistedTerminalMessageIds({
      run,
      assistantMessageId: null,
      findMessage: async ({ messageId }) => {
        lookedUp.push(messageId);
        return null;
      },
    });
    assert.deepEqual(ids, { userMessageId: null, assistantMessageId: null });
    assert.deepEqual(
      lookedUp,
      ["send", "edit"].includes(mode) ? ["run-user-run-1"] : [],
    );
  });
}

for (const invalidField of [
  "teamId",
  "workspaceId",
  "threadId",
  "role",
  "createdBy",
] as const) {
  test(`an unbound user message with a mismatched ${invalidField} is not adopted`, async () => {
    const run = createRun({ userMessageId: null, assistantMessageId: null });
    const candidate = {
      id: "run-user-run-1",
      teamId: run.teamId,
      workspaceId: run.workspaceId,
      threadId: run.threadId,
      role: "user",
      createdBy: run.userId,
      [invalidField]: "other",
    };
    const ids = await testExports.resolvePersistedTerminalMessageIds({
      run,
      assistantMessageId: null,
      findMessage: async () => candidate as never,
    });
    assert.equal(ids.userMessageId, null);
  });
}

for (const invalidField of [
  "teamId",
  "workspaceId",
  "threadId",
  "role",
] as const) {
  test(`an assistant candidate with a mismatched ${invalidField} is not adopted`, async () => {
    const run = createRun({ assistantMessageId: null });
    const candidate = {
      id: "candidate-assistant",
      teamId: run.teamId,
      workspaceId: run.workspaceId,
      threadId: run.threadId,
      role: "assistant",
      [invalidField]: "other",
    };
    const ids = await testExports.resolvePersistedTerminalMessageIds({
      run,
      assistantMessageId: candidate.id,
      findMessage: async () => candidate as never,
    });
    assert.equal(ids.assistantMessageId, null);
  });
}

test("durable runner classifies LangChain sandbox execute approval errors", () => {
  const error = new Error("MiddlewareError", {
    cause: new Error(
      "SANDBOX_EXECUTE_TOOL_CALL_ID_REQUIRED: sandbox execute requires an approved stable tool call id from HITL resume metadata.",
    ),
  });

  const contentError = testExports.toDurableRunContentError(error);

  assert.equal(contentError.code, SANDBOX_EXECUTE_TOOL_CALL_ID_REQUIRED);
  assert.equal(contentError.statusCode, 403);
});

test("a run refused for credits records the credit code, not a generic failure", () => {
  const refusal = new BillingAdmissionError({
    allowed: false,
    reason: "insufficient_credits",
    availableCredits: 0,
    billingMode: "enforced",
  });

  // Thrown as is while the turn opens its billing scope, or wrapped by the
  // agent when a later billed call is refused.
  for (const error of [
    refusal,
    new Error("MiddlewareError", { cause: refusal }),
  ]) {
    for (const mapped of [
      testExports.toDurableRunContentError(error),
      toObservationError(error),
    ]) {
      assert.ok(mapped instanceof ContentError);
      assert.equal(mapped.code, "BILLING_ADMISSION_DENIED");
      assert.equal(mapped.statusCode, 402);
      assert.equal(mapped.message, "You are out of credits.");
      assert.doesNotMatch(mapped.message, /available credits/);
    }
  }
});

test("waiting approval metadata keeps confirmation and resume checkpoint", () => {
  const run = createRun({
    status: "waiting_for_approval",
  });

  const metadata = testExports.buildSnapshotMetadata({
    currentMetadata: {
      modelAlias: "gpt-5",
      staleValue: true,
    },
    run,
    snapshot: {
      finishReason: "tool_confirmation_requested",
      agentCheckpoint: {
        beforeInput: null,
        beforeAssistant: null,
        resume: {
          threadId: "agent-thread-1",
          checkpointId: "checkpoint-1",
        },
        final: null,
      },
      reasoning: "Need to ask for approval.",
      reasoningRun: { runId: "run-1", parentRunId: null, base: "" },
      reasoningSegments: [
        {
          id: "reasoning-before-approval",
          text: "Need to ask for approval.",
          sequence: 1,
        },
      ],
      thinkingSteps: [
        {
          id: "thinking-before-approval",
          title: "Preparing approval",
          status: "completed",
          items: [],
          sequence: 2,
        },
      ],
      toolCalls: [
        {
          id: "tool-1",
          tool: "delete_notion_page",
          input: {},
          output: {
            type: "tool_confirmation_request",
            schemaVersion: 1,
            id: "action-1",
            status: "proposed",
          },
          status: "approval_requested",
        },
      ],
    },
  });

  assert.equal(metadata.finishReason, "tool_confirmation_requested");
  assert.equal(metadata.reasoning, "Need to ask for approval.");
  // Persisted segments are structure only; the text is in `reasoning`.
  assert.deepEqual(metadata.reasoningSegments, [
    {
      id: "reasoning-before-approval",
      sequence: 1,
    },
  ]);
  assert.deepEqual(metadata.thinkingSteps, [
    {
      id: "thinking-before-approval",
      title: "Preparing approval",
      status: "completed",
      items: [],
      sequence: 2,
    },
  ]);
  assert.deepEqual(metadata.agentCheckpoint, {
    beforeInput: null,
    beforeAssistant: null,
    resume: {
      threadId: "agent-thread-1",
      checkpointId: "checkpoint-1",
    },
    final: null,
  });
  assert.deepEqual(metadata.threadRun, {
    assistantMessageId: "assistant-message-1",
    id: "run-1",
    idempotencyKey: "sourceweft-web-run:run-1",
    status: "waiting_for_approval",
    mode: "send",
    streamKey: "chat-run-events:run-1",
  });
  assert.deepEqual(
    (metadata.toolCalls as Array<{ output?: { id?: string } }>).map(
      (toolCall) => toolCall.output?.id,
    ),
    ["action-1"],
  );
});

test("finish snapshot captures agent checkpoint for approval resume", () => {
  const snapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "finish",
      finishReason: "tool_confirmation_requested",
      agentCheckpoint: {
        beforeInput: null,
        beforeAssistant: null,
        resume: {
          threadId: "agent-thread-1",
          checkpointId: "checkpoint-1",
        },
        final: null,
      },
    },
  );

  assert.equal(snapshot.finishReason, "tool_confirmation_requested");
  assert.deepEqual(snapshot.agentCheckpoint, {
    beforeInput: null,
    beforeAssistant: null,
    resume: {
      threadId: "agent-thread-1",
      checkpointId: "checkpoint-1",
    },
    final: null,
  });
});

test("approval continuation keeps the prepared assistant message id", () => {
  assert.equal(
    testExports.resolvePreparedAssistantMessageId({
      prepared: {
        assistantMessageId: "assistant-existing",
        assistantMessageIdOverride: null,
      },
      placeholderId: "assistant-placeholder",
    }),
    "assistant-existing",
  );

  assert.equal(
    testExports.resolvePreparedAssistantMessageId({
      prepared: { assistantMessageId: null, assistantMessageIdOverride: null },
      placeholderId: "assistant-placeholder",
    }),
    "assistant-placeholder",
  );
});

test("run snapshots replace reasoning updates for the same segment", () => {
  const firstSnapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "reasoning",
      reasoning: "before",
      segment: {
        id: "model-reasoning-1",
        text: "before",
        sequence: 1,
        phase: "initial",
      },
    },
  );
  const updatedFirstSnapshot = testExports.updateSnapshotFromPayload(
    firstSnapshot,
    {
      type: "reasoning",
      reasoning: " tool",
      segment: {
        id: "model-reasoning-1",
        text: "before tool",
        sequence: 1,
        phase: "initial",
      },
    },
  );
  const afterToolSnapshot = testExports.updateSnapshotFromPayload(
    updatedFirstSnapshot,
    {
      type: "reasoning",
      reasoning: "after",
      segment: {
        id: "model-reasoning-1",
        text: "after",
        sequence: 3,
        phase: "after_tool",
        toolCallId: "tool-1",
        tool: "search_notion_pages",
      },
    },
  );

  assert.equal(afterToolSnapshot.reasoning, "before toolafter");
  assert.deepEqual(
    (
      afterToolSnapshot.reasoningSegments as Array<{
        text: string;
        toolCallId?: string;
      }>
    ).map((segment) => ({
      text: segment.text,
      toolCallId: segment.toolCallId,
    })),
    [
      {
        text: "after",
        toolCallId: "tool-1",
      },
    ],
  );
});

test("run snapshots update streaming reasoning deltas in one trace part", () => {
  let snapshot = {};
  for (const text of ["The user", "The user wants", "The user wants TEST"]) {
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type: "reasoning",
      reasoning: text,
      segment: {
        id: "model-reasoning-1",
        text,
        sequence: 1,
        phase: "initial",
      },
    });
  }

  assert.deepEqual(
    (
      (
        snapshot as {
          reasoningSegments?: Array<{ id: string; text: string }>;
        }
      ).reasoningSegments ?? []
    ).map((segment) => `${segment.id}:${segment.text}`),
    ["model-reasoning-1:The user wants TEST"],
  );
  assert.deepEqual(
    (
      (
        snapshot as {
          traceParts?: Array<{ kind: string; order: number; text?: string }>;
        }
      ).traceParts ?? []
    ).map((part) => `${part.order}:${part.kind}:${part.text ?? ""}`),
    // Reasoning trace parts are structure only.
    ["0:reasoning:"],
  );
});

test("run snapshots keep append-only trace events by sequence", () => {
  const firstSnapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "reasoning",
      reasoning: "before",
      segment: {
        id: "model-reasoning-1",
        text: "before",
        sequence: 1,
        phase: "initial",
      },
    },
  );
  const toolSnapshot = testExports.updateSnapshotFromPayload(firstSnapshot, {
    type: "tool-call-result",
    id: "search-page",
    tool: "search_notion_pages",
    toolCall: {
      id: "search-page",
      tool: "search_notion_pages",
      input: {},
      output: null,
      status: "completed",
      sequence: 2,
    },
  });
  const afterToolSnapshot = testExports.updateSnapshotFromPayload(
    toolSnapshot,
    {
      type: "reasoning",
      reasoning: "after",
      segment: {
        id: "model-reasoning-1",
        text: "after",
        sequence: 3,
        phase: "after_tool",
        toolCallId: "search-page",
        tool: "search_notion_pages",
      },
    },
  );

  assert.deepEqual(
    (
      afterToolSnapshot.traceEvents as Array<{
        id: string;
        sequence: number;
        type: string;
      }>
    ).map((event) => `${event.sequence}:${event.type}:${event.id}`),
    [
      "1:reasoning:model-reasoning-1:1:initial:reasoning",
      "2:tool-call:search-page:2:tool-call-result:1",
      "3:reasoning:model-reasoning-1:3:after_tool:reasoning",
    ],
  );
});

test("run snapshots create tool trace parts from stable event payloads without toolCall", () => {
  const snapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "tool-call-event",
      id: "pptx-tool",
      tool: "publish_artifact",
      data: {
        type: "publish_artifact_progress",
        stage: "planning",
        title: "Quarterly review",
      },
    },
  );

  assert.deepEqual(snapshot.toolCalls, [
    {
      id: "pptx-tool",
      tool: "publish_artifact",
      input: {},
      output: {
        type: "publish_artifact_progress",
        stage: "planning",
        title: "Quarterly review",
      },
      status: "running",
      latencyMs: null,
      error: null,
    },
  ]);
  // The tool trace part carries identity and status only; the progress
  // data (the canonical output copy) is asserted on snapshot.toolCalls above.
  assert.deepEqual(
    (
      snapshot.traceParts as Array<{
        kind: string;
        toolCallId?: string;
        status?: string;
        output?: unknown;
      }>
    ).map((part) => ({
      kind: part.kind,
      toolCallId: part.toolCallId,
      status: part.status,
      hasOutput: part.output !== undefined,
    })),
    [
      {
        kind: "tool",
        toolCallId: "pptx-tool",
        status: "running",
        hasOutput: false,
      },
    ],
  );
});

test("run snapshots keep separate tool trace events for start event result and end", () => {
  let snapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "tool-call-start",
      id: "search-page",
      tool: "search_sources",
      input: { query: "Q1" },
      toolCall: {
        id: "search-page",
        tool: "search_sources",
        input: { query: "Q1" },
        output: null,
        status: "running",
        latencyMs: null,
        error: null,
        sequence: 2,
      },
    },
  );
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-event",
    id: "search-page",
    tool: "search_sources",
    data: { type: "search_progress", count: 3 },
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-result",
    id: "search-page",
    tool: "search_sources",
    output: { query: "Q1", hitCount: 3 },
    latencyMs: 42,
    toolCall: {
      id: "search-page",
      tool: "search_sources",
      input: { query: "Q1" },
      output: { query: "Q1", hitCount: 3 },
      status: "completed",
      latencyMs: 42,
      error: null,
      sequence: 2,
    },
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-end",
    id: "search-page",
    tool: "search_sources",
    status: "completed",
    latencyMs: 42,
    toolCall: {
      id: "search-page",
      tool: "search_sources",
      input: { query: "Q1" },
      output: { query: "Q1", hitCount: 3 },
      status: "completed",
      latencyMs: 42,
      error: null,
      sequence: 2,
    },
  });

  assert.deepEqual(
    (
      snapshot.traceEvents as Array<{
        eventType: string;
        id: string;
        itemId: string;
      }>
    ).map((event) => `${event.eventType}:${event.id}:${event.itemId}`),
    [
      "tool-call-start:search-page:2:tool-call-start:0:search-page",
      "tool-call-event:search-page:search_progress:tool-call-event:1:search-page",
      "tool-call-result:search-page:2:tool-call-result:2:search-page",
      "tool-call-end:search-page:2:tool-call-end:3:search-page",
    ],
  );
  assert.deepEqual(
    (
      snapshot.traceParts as Array<{
        kind: string;
        status?: string;
        toolCallId?: string;
      }>
    ).map((part) => `${part.kind}:${part.toolCallId}:${part.status}`),
    ["tool:search-page:completed"],
  );
});

test("run snapshots keep one reasoning segment record per id as its deltas stream", () => {
  const reasoning = (id: string, chunk: string, durationMs: number) => ({
    type: "reasoning",
    reasoning: chunk,
    // What the SSE event carries: the segment without its text.
    segment: { id, sequence: 1, durationMs, phase: "initial" },
  });
  let snapshot = testExports.updateSnapshotFromPayload(
    {},
    reasoning("seg-1", "Let", 5),
  );
  snapshot = testExports.updateSnapshotFromPayload(
    snapshot,
    reasoning("seg-1", " me think", 45),
  );
  assert.equal(snapshot.reasoning, "Let me think");
  assert.deepEqual(snapshot.reasoningSegments, [
    { id: "seg-1", sequence: 1, durationMs: 45, phase: "initial" },
  ]);

  snapshot = testExports.updateSnapshotFromPayload(
    snapshot,
    reasoning("seg-2", "Then", 3),
  );
  assert.deepEqual(
    (snapshot.reasoningSegments as Array<{ id: string }>).map((s) => s.id),
    ["seg-1", "seg-2"],
  );
});

test("run snapshots preserve streamed text render blocks", () => {
  const deltaSnapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "text-delta",
      delta: "First",
    },
  );
  const appendedSnapshot = testExports.updateSnapshotFromPayload(
    deltaSnapshot,
    {
      type: "text-delta",
      delta: " second",
    },
  );
  const replacedSnapshot = testExports.updateSnapshotFromPayload(
    appendedSnapshot,
    {
      type: "text-replace",
      text: "Replacement",
    },
  );

  assert.equal(appendedSnapshot.assistantContent, "First second");
  assert.deepEqual(appendedSnapshot.renderBlocks, [
    {
      id: "text-1",
      type: "text",
      text: "First second",
    },
  ]);
  assert.deepEqual(replacedSnapshot.renderBlocks, [
    {
      id: "text-1",
      type: "text",
      text: "Replacement",
    },
  ]);
});

test("run snapshots preserve text segmentation on text replace", () => {
  const firstTextSnapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "text-delta",
      delta: "Found pages.",
    },
  );
  const toolSnapshot = testExports.updateSnapshotFromPayload(
    firstTextSnapshot,
    {
      type: "tool-call-start",
      id: "create-page",
      tool: "create_notion_page",
    },
  );
  const secondTextSnapshot = testExports.updateSnapshotFromPayload(
    toolSnapshot,
    {
      type: "text-delta",
      delta: "Creation rejected.",
    },
  );
  const replacedSnapshot = testExports.updateSnapshotFromPayload(
    secondTextSnapshot,
    {
      type: "text-replace",
      text: "Found pages.Creation rejected. Final summary.",
    },
  );

  assert.deepEqual(replacedSnapshot.renderBlocks, [
    {
      id: "text-1",
      type: "text",
      text: "Found pages.",
    },
    {
      id: "tool-create-page",
      type: "tool",
      toolCallId: "create-page",
    },
    {
      id: "text-3",
      type: "text",
      text: "Creation rejected. Final summary.",
    },
  ]);
});

test("run snapshots preserve generated artifact render blocks generically", () => {
  const textSnapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "text-delta",
      delta: "Here is the artifact:",
    },
  );
  const imageSnapshot = testExports.updateSnapshotFromPayload(textSnapshot, {
    type: "tool-call-start",
    id: "image-tool",
    tool: "generate_image",
    input: { prompt: "diagram" },
    toolCall: {
      id: "image-tool",
      tool: "generate_image",
      input: { prompt: "diagram" },
      output: null,
      status: "running",
      latencyMs: null,
      error: null,
      sequence: 1,
    },
  });
  const presentationSnapshot = testExports.updateSnapshotFromPayload(
    imageSnapshot,
    {
      type: "tool-call-event",
      id: "pptx-tool",
      tool: "publish_artifact",
      data: {
        type: "publish_artifact_progress",
        stage: "planning",
        toolCallId: "pptx-tool",
        title: "ASR",
      },
    },
  );
  const duplicatePresentationSnapshot = testExports.updateSnapshotFromPayload(
    presentationSnapshot,
    {
      type: "tool-call-start",
      id: "pptx-tool",
      tool: "publish_artifact",
    },
  );
  const searchSnapshotBeforePublish = testExports.updateSnapshotFromPayload(
    duplicatePresentationSnapshot,
    {
      type: "tool-call-start",
      id: "search-tool",
      tool: "search_sources",
    },
  );

  // Tool events reconstruct progress blocks only. A committed artifact output
  // arrives through the publisher-owned result path, never from tool presence.
  assert.deepEqual(searchSnapshotBeforePublish.renderBlocks, [
    {
      id: "text-1",
      type: "text",
      text: "Here is the artifact:",
    },
    {
      id: "tool-image-tool",
      type: "tool",
      toolCallId: "image-tool",
    },
    {
      id: "tool-pptx-tool",
      type: "tool",
      toolCallId: "pptx-tool",
    },
    {
      id: "tool-search-tool",
      type: "tool",
      toolCallId: "search-tool",
    },
  ]);
  const searchSnapshot = testExports.updateSnapshotFromPayload(
    searchSnapshotBeforePublish,
    {
      type: "tool-call-result",
      id: "pptx-tool",
      tool: "publish_artifact",
      output: {
        artifact_id: "artifact-1",
        artifact_url:
          "/artifact-preview?artifactId=artifact-1&workspaceId=workspace-1",
        status: "ready",
        title: "ASR",
      },
      latencyMs: 120,
      toolCall: {
        id: "pptx-tool",
        tool: "publish_artifact",
        input: {},
        output: {
          artifact_id: "artifact-1",
          artifact_url:
            "/artifact-preview?artifactId=artifact-1&workspaceId=workspace-1",
          status: "ready",
          title: "ASR",
        },
        status: "completed",
        latencyMs: 120,
        error: null,
      },
    },
  );

  // A tool result alone cannot synthesize a published artifact output.
  assert.deepEqual(searchSnapshot.renderBlocks, [
    {
      id: "text-1",
      type: "text",
      text: "Here is the artifact:",
    },
    {
      id: "tool-image-tool",
      type: "tool",
      toolCallId: "image-tool",
    },
    {
      id: "tool-pptx-tool",
      type: "tool",
      toolCallId: "pptx-tool",
    },
    {
      id: "tool-search-tool",
      type: "tool",
      toolCallId: "search-tool",
    },
  ]);
  assert.deepEqual(searchSnapshot.toolCalls, [
    {
      id: "image-tool",
      tool: "generate_image",
      input: { prompt: "diagram" },
      output: null,
      status: "running",
      latencyMs: null,
      error: null,
      sequence: 1,
    },
    {
      id: "search-tool",
      tool: "search_sources",
      input: {},
      output: null,
      status: "running",
      latencyMs: null,
      error: null,
    },
    {
      id: "pptx-tool",
      tool: "publish_artifact",
      input: {},
      output: {
        artifact_id: "artifact-1",
        artifact_url:
          "/artifact-preview?artifactId=artifact-1&workspaceId=workspace-1",
        stage: "planning",
        status: "ready",
        title: "ASR",
        toolCallId: "pptx-tool",
        type: "publish_artifact_progress",
      },
      status: "completed",
      latencyMs: 120,
      error: null,
    },
  ]);
});

test("final run resolution preserves externally terminalized cancellation", () => {
  const runningRun = createRun({ status: "running" });
  const cancelledRun = createRun({
    status: "cancelled",
    errorCode: "CLIENT_CANCELLED",
    errorMessage: "Chat run was cancelled",
  });

  const resolved = testExports.resolveFinalRunAfterFinish({
    finished: null,
    latest: cancelledRun,
    run: runningRun,
  });

  assert.equal(resolved.status, "cancelled");
  assert.equal(resolved.errorCode, "CLIENT_CANCELLED");
});

test("early durable preparation preserves safe configuration failures", async () => {
  const { ModelGatewayError } =
    await import("../../../shared/model-gateway/errors");
  const { toContentError } = await import("../../content/model-gateway-error");
  const gatewayError = new ModelGatewayError({
    code: "CONFIGURATION",
    message: "No ready target: private-provider private-secret",
  });
  for (const source of [
    gatewayError,
    new Error("MiddlewareError", { cause: gatewayError }),
    {
      error: {
        code: "CONFIGURATION",
        message: gatewayError.message,
        retryable: false,
      },
    },
  ]) {
    const mapped = toContentError(source);
    const durable = testExports.toDurableRunContentError(source);
    assert.equal(durable.code, "MODEL_CONFIGURATION_ERROR");
    assert.equal(durable.statusCode, 503);
    assert.equal(durable.message, mapped.message);
    assert.doesNotMatch(durable.message, /private-provider|private-secret/);
  }
  const existing = new ContentError(
    403,
    "THREAD_FORBIDDEN",
    "Thread access denied",
  );
  assert.equal(testExports.toDurableRunContentError(existing), existing);
  assert.equal(
    testExports.toDurableRunContentError(new Error("Failed query: unavailable"))
      .code,
    "CHAT_RUN_FAILED",
  );
});

test("MCP display identity survives durable events, trace parts, and persisted snapshots", () => {
  const tool =
    "mcp__com_microsoft_microsoft-learn-mc_371294fd__microso_9eda69db";
  const mcpDisplay = {
    serverName: "Microsoft Learn MCP",
    toolName: "microsoft_docs_search",
  };
  let snapshot: ChatRunSnapshot = {};
  for (const type of ["tool-call-start", "tool-call-result", "tool-call-end"]) {
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type,
      toolCall: {
        id: "search-call",
        tool,
        input: {},
        status: type === "tool-call-start" ? "running" : "completed",
        mcpDisplay,
      },
      output: {
        name: "mcp__com_microsoft_microsoft-learn-mc_371294fd__microsoft_docs_search",
      },
    });
    assert.deepEqual(
      toToolCallTrace(snapshot.toolCalls?.[0])?.mcpDisplay,
      mcpDisplay,
    );
    const part = normalizeTraceParts(snapshot.traceParts).find(
      (part) => part.kind === "tool",
    );
    assert.deepEqual(
      part?.kind === "tool" ? part.mcpDisplay : undefined,
      mcpDisplay,
    );
  }
  const metadata = testExports.buildSnapshotMetadata({
    currentMetadata: {},
    run: createRun(),
    snapshot: JSON.parse(JSON.stringify(snapshot)),
  });
  assert.deepEqual(
    (metadata.toolCalls as Array<{ mcpDisplay: unknown }>)[0]?.mcpDisplay,
    mcpDisplay,
  );
  // The web normalizer recovers display identity for older finalized records
  // from the trace event's toolCall; it must survive the output-free projection.
  const traceEvents = metadata.traceEvents as Array<{
    toolCall?: { id?: string; tool?: string; mcpDisplay?: unknown };
  }>;
  assert.equal(traceEvents.length, 3);
  for (const event of traceEvents) {
    assert.equal(event.toolCall?.id, "search-call");
    assert.equal(event.toolCall?.tool, tool);
    assert.deepEqual(event.toolCall?.mcpDisplay, mcpDisplay);
  }
});

test("slow assistant snapshot writes keep a full cooldown after successful completion and force keeps the latest text", async () => {
  let clock = 1_000;
  let content = "first";
  const saved: string[] = [];
  const flush = testExports.createAssistantSnapshotFlushWindow({
    now: () => clock,
  });
  const persist = async () => {
    saved.push(content);
    clock += 750;
  };
  await flush(persist);
  assert.deepEqual(saved, ["first"]);
  content += " raw one";
  await flush(persist);
  clock += 499;
  content += " raw two";
  await flush(persist);
  assert.deepEqual(saved, ["first"]);
  // A forced terminal boundary bypasses the window and persists all buffered text.
  await flush(persist, true);
  assert.deepEqual(saved, ["first", "first raw one raw two"]);
  content += " later";
  clock += 500;
  await flush(persist);
  assert.equal(saved.at(-1), content);
});

test("failed assistant snapshot writes propagate and never start a success cooldown", async () => {
  let clock = 1_000;
  let attempts = 0;
  const flush = testExports.createAssistantSnapshotFlushWindow({
    now: () => clock,
  });
  await assert.rejects(
    flush(async () => {
      attempts++;
      clock += 750;
      throw new Error("write failed");
    }),
    /write failed/,
  );
  await flush(async () => {
    attempts++;
  });
  assert.equal(attempts, 2);
});

test("typed global tool budgets remain safe and distinct at the terminal error boundary", () => {
  const source = new ToolCallLimitExceededError(
    301,
    20,
    300,
    48,
    "private-tool-name",
  );
  for (const candidate of [
    source,
    new Error("private-wrapper", { cause: source }),
  ]) {
    const mapped = testExports.toDurableRunContentError(candidate);
    assert.equal(mapped.code, "AGENT_TOOL_BUDGET_EXCEEDED");
    assert.equal(mapped.statusCode, 409);
    assert.equal(mapped.recoverable, false);
    assert.deepEqual(mapped.details, { scope: "thread", retryable: false });
    assert.doesNotMatch(mapped.message, /private/);
  }
  assert.notEqual(
    testExports.toDurableRunContentError(new Error("Tool call limit exceeded"))
      .code,
    "AGENT_TOOL_BUDGET_EXCEEDED",
  );
});

test("step-limit stop survives error then bare finish, message reload, and explicit clearing", () => {
  const agentRunStop = {
    reason: "step_limit",
    steps: 400,
    limit: 400,
    canContinue: true,
    summaryStatus: "failed",
  } as const;
  let snapshot = testExports.updateSnapshotFromPayload(
    {},
    { type: "error", code: "AGENT_STEP_SUMMARY_FAILED", agentRunStop },
  );
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "finish",
  });
  assert.deepEqual(snapshot.agentRunStop, agentRunStop);
  const metadata = buildAssistantMessageSnapshotMetadata({
    currentMetadata: {},
    run: createRun({ status: "failed" }),
    snapshot,
  });
  assert.deepEqual(metadata.agentRunStop, agentRunStop);
  const cleared = testExports.updateSnapshotFromPayload(snapshot, {
    type: "finish",
    agentRunStop: null,
  });
  assert.equal(cleared.agentRunStop, null);
  const cancelled = testExports.updateSnapshotFromPayload(snapshot, {
    type: "error",
    code: "CLIENT_CANCELLED",
    agentRunStop,
  });
  assert.equal(cancelled.agentRunStop, null);
  const nextMetadata = buildAssistantMessageSnapshotMetadata({
    currentMetadata: metadata,
    run: createRun({ status: "cancelled" }),
    snapshot: cancelled,
  });
  assert.equal(nextMetadata.agentRunStop, undefined);
});

test("cancellation message writers reject a late successful step-limit marker", () => {
  const agentRunStop = {
    reason: "step_limit",
    steps: 400,
    limit: 400,
    canContinue: true,
    summaryStatus: "completed",
  } as const;
  for (const status of ["cancel_requested", "cancelled"] as const) {
    const input = {
      currentMetadata: { agentRunStop },
      run: createRun({ status }),
      snapshot: { agentRunStop },
    };
    assert.equal(
      buildAssistantMessageSnapshotMetadata(input).agentRunStop,
      undefined,
    );
    assert.equal(
      buildAssistantMessageConfirmationMetadata(input).agentRunStop,
      undefined,
    );
    assert.equal(
      testExports.buildSnapshotMetadata(input).agentRunStop,
      undefined,
    );
  }
});

test("closing progress survives approval/reload and rejects regressions and late terminal events", () => {
  const closing = {
    policyVersion: 2,
    phase: "closing",
    normalSteps: 400,
    normalLimit: 400,
    closingSteps: 1,
    closingLimit: 40,
    steps: 401,
    limit: 440,
  } as const;
  let snapshot = testExports.updateSnapshotFromPayload(
    {},
    { type: "agent-run-progress", progress: closing },
  );
  assert.deepEqual(snapshot.agentRunProgress, closing);
  assert.equal(snapshot.agentRunStop, undefined);
  for (const status of [
    "running",
    "waiting_for_approval",
    "completed",
    "failed",
  ] as const) {
    const input = { currentMetadata: {}, run: createRun({ status }), snapshot };
    assert.deepEqual(
      buildAssistantMessageSnapshotMetadata(input).agentRunProgress,
      closing,
    );
    assert.deepEqual(
      buildAssistantMessageConfirmationMetadata(input).agentRunProgress,
      closing,
    );
    assert.deepEqual(
      testExports.buildSnapshotMetadata(input).agentRunProgress,
      closing,
    );
  }
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "agent-run-progress",
    progress: {
      ...closing,
      phase: "working",
      closingSteps: 0,
      steps: 400,
    },
  });
  assert.deepEqual(snapshot.agentRunProgress, closing);
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "finish",
    finishReason: "stop",
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "agent-run-progress",
    progress: {
      ...closing,
      phase: "finalizing",
      closingSteps: 40,
      steps: 440,
    },
  });
  assert.deepEqual(snapshot.agentRunProgress, closing);
  const cancelled = testExports.updateSnapshotFromPayload(snapshot, {
    type: "error",
    code: "CLIENT_CANCELLED",
  });
  assert.equal(cancelled.agentRunProgress, null);
  assert.equal(
    buildAssistantMessageSnapshotMetadata({
      currentMetadata: { agentRunProgress: closing },
      run: createRun({ status: "cancelled" }),
      snapshot,
    }).agentRunProgress,
    undefined,
  );
});

test("successive late phase events cannot resurrect an error or cancellation snapshot", () => {
  const progress = {
    policyVersion: 2,
    phase: "closing",
    normalSteps: 400,
    normalLimit: 400,
    closingSteps: 1,
    closingLimit: 40,
    steps: 401,
    limit: 440,
  } as const;
  for (const code of ["CLIENT_CANCELLED", "MODEL_UPSTREAM_ERROR"]) {
    const stopped = testExports.updateSnapshotFromPayload(
      {},
      { type: "error", code },
    );
    let snapshot = stopped;
    for (let i = 0; i < 2; i++)
      snapshot = testExports.updateSnapshotFromPayload(snapshot, {
        type: "agent-run-progress",
        progress,
      });
    assert.deepEqual(snapshot, stopped);
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type: "thread-title",
      title: "late title",
    });
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type: "agent-run-progress",
      progress,
    });
    assert.equal(snapshot.agentRunProgress, stopped.agentRunProgress);
    snapshot = testExports.updateSnapshotFromPayload(snapshot, {
      type: "finish",
      agentRunProgress: progress,
    });
    assert.equal(snapshot.agentRunProgress, stopped.agentRunProgress);
    assert.equal(snapshot.lastEventType, "finish");
  }
});

test("same-call retries distinguish omitted errors, explicit clearing and new failures", () => {
  const failed = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "tool-call-error",
      id: "retry-read",
      tool: "read_file",
      error: "sandbox unhealthy",
      toolCall: {
        id: "retry-read",
        tool: "read_file",
        status: "error",
        error: "sandbox unhealthy",
      },
    },
  );
  const omitted = testExports.updateSnapshotFromPayload(failed, {
    type: "tool-call-end",
    id: "retry-read",
    status: "completed",
  });
  assert.equal(
    toToolCallTrace(omitted.toolCalls?.[0])?.error,
    "sandbox unhealthy",
  );
  const cleared = testExports.updateSnapshotFromPayload(failed, {
    type: "tool-call-result",
    id: "retry-read",
    toolCall: {
      id: "retry-read",
      tool: "read_file",
      status: "completed",
      error: null,
    },
    output: { content: "verified bytes" },
  });
  assert.equal(toToolCallTrace(cleared.toolCalls?.[0])?.error, null);
  const restarted = testExports.updateSnapshotFromPayload(failed, {
    type: "tool-call-start",
    id: "retry-read",
    tool: "read_file",
  });
  assert.equal(toToolCallTrace(restarted.toolCalls?.[0])?.error, null);
  assert.equal(toToolCallTrace(restarted.toolCalls?.[0])?.status, "running");
  const failedAgain = testExports.updateSnapshotFromPayload(restarted, {
    type: "tool-call-error",
    id: "retry-read",
    error: "new permission failure",
  });
  assert.equal(
    toToolCallTrace(failedAgain.toolCalls?.[0])?.error,
    "new permission failure",
  );
  const explicitTopLevelClear = testExports.updateSnapshotFromPayload(
    failedAgain,
    { type: "tool-call-result", id: "retry-read", error: null },
  );
  assert.equal(
    toToolCallTrace(explicitTopLevelClear.toolCalls?.[0])?.error,
    null,
  );
});

test("tool-call trace events keep identity and state but never the tool input or output", () => {
  const output = { text: "x".repeat(100_000) }; // one 100 KB tool result
  const input = { path: "notes.md", content: "y".repeat(20_000) };
  const mcpDisplay = { serverName: "Notion", toolName: "search_pages" };
  const toolCall = (status: string, latencyMs: number | null) => ({
    id: "write-1",
    tool: "write_file",
    input,
    output: status === "running" ? null : output,
    status,
    latencyMs,
    error: null,
    sequence: 4,
    mcpDisplay,
    approvalState: "approved",
    approvalConfirmationId: "confirm-1",
    producer: {
      kind: "subagent",
      subagentType: "writer",
      taskCallId: "task-1",
    },
  });
  let snapshot: ChatRunSnapshot = {};
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-start",
    id: "write-1",
    tool: "write_file",
    input,
    toolCall: toolCall("running", null),
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-event",
    id: "write-1",
    tool: "write_file",
    data: {
      type: "write_progress",
      bytes: 100_000,
      preview: "x".repeat(50_000),
    },
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-result",
    id: "write-1",
    tool: "write_file",
    output,
    latencyMs: 42,
    toolCall: toolCall("completed", 42),
  });
  snapshot = testExports.updateSnapshotFromPayload(snapshot, {
    type: "tool-call-end",
    id: "write-1",
    tool: "write_file",
    status: "completed",
    latencyMs: 42,
    toolCall: toolCall("completed", 42),
  });

  // The output lives exactly once, on the snapshot tool call.
  assert.deepEqual(toToolCallTrace(snapshot.toolCalls?.[0])?.output, {
    type: "write_progress",
    bytes: 100_000,
    preview: "x".repeat(50_000),
    text: output.text,
  });
  assert.equal(
    toToolCallTrace(snapshot.toolCalls?.[0])?.input.content,
    input.content,
  );

  const events = (snapshot.traceEvents ?? []) as Array<Record<string, unknown>>;
  assert.deepEqual(
    events.map((event) => event.eventType),
    ["tool-call-start", "tool-call-event", "tool-call-result", "tool-call-end"],
  );
  for (const event of events) {
    const serialized = JSON.stringify(event);
    assert.ok(
      serialized.length < 2_048,
      `${event.eventType} trace event is ${serialized.length} bytes`,
    );
    assert.equal("payload" in event, false, `${event.eventType} keeps payload`);
    assert.doesNotMatch(serialized, /xxxxxxxxxx|yyyyyyyyyy/);
    assert.equal(event.type, "tool-call");
    assert.equal(event.itemId, "write-1");
    assert.equal(event.tool, "write_file");
  }
  // The stable payload (no toolCall) still yields an event without a toolCall.
  assert.equal(events[1]?.toolCall, undefined);
  assert.deepEqual(events[2]?.toolCall, {
    id: "write-1",
    tool: "write_file",
    mcpDisplay,
    status: "completed",
    latencyMs: 42,
    error: null,
    sequence: 4,
    approvalState: "approved",
    approvalConfirmationId: "confirm-1",
    producer: {
      kind: "subagent",
      subagentType: "writer",
      taskCallId: "task-1",
    },
  });
  assert.deepEqual(
    events.map((event) => `${event.sequence}:${event.id}`),
    [
      "4:write-1:4:tool-call-start:0",
      "null:write-1:write_progress:tool-call-event:1",
      "4:write-1:4:tool-call-result:2",
      "4:write-1:4:tool-call-end:3",
    ],
  );

  // The assistant message metadata inherits the bounded events verbatim.
  const metadata = testExports.buildSnapshotMetadata({
    currentMetadata: {},
    run: createRun(),
    snapshot: JSON.parse(JSON.stringify(snapshot)),
  });
  assert.ok(
    JSON.stringify(metadata.traceEvents).length < 4 * 2_048,
    "metadata.traceEvents is not bounded",
  );
  assert.deepEqual(
    toToolCallTrace((metadata.toolCalls as unknown[])[0])?.output,
    toToolCallTrace(snapshot.toolCalls?.[0])?.output,
  );
});

test("tool-call-error trace events keep the error state without the payload", () => {
  const snapshot = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "tool-call-error",
      id: "read-1",
      tool: "read_file",
      error: "permission denied",
      input: { path: "secret.txt" },
      toolCall: {
        id: "read-1",
        tool: "read_file",
        input: { path: "secret.txt" },
        output: { partial: "z".repeat(10_000) },
        status: "error",
        latencyMs: 7,
        error: "permission denied",
        sequence: 1,
      },
    },
  );
  const [event] = (snapshot.traceEvents ?? []) as Array<
    Record<string, unknown>
  >;
  assert.ok(event);
  assert.equal(event.eventType, "tool-call-error");
  assert.equal("payload" in event, false);
  assert.deepEqual(event.toolCall, {
    id: "read-1",
    tool: "read_file",
    status: "error",
    latencyMs: 7,
    error: "permission denied",
    sequence: 1,
  });
  assert.equal(
    toToolCallTrace(snapshot.toolCalls?.[0])?.error,
    "permission denied",
  );

  // A tool may echo its whole stdout into `error`; the trace event caps it,
  // the canonical toolCalls[id].error keeps the full text.
  const longError = "e".repeat(50_000);
  const capped = testExports.updateSnapshotFromPayload(
    {},
    {
      type: "tool-call-error",
      id: "run-1",
      tool: "execute",
      error: longError,
      toolCall: {
        id: "run-1",
        tool: "execute",
        input: {},
        output: null,
        status: "error",
        latencyMs: 3,
        error: longError,
        sequence: 1,
      },
    },
  );
  const [cappedEvent] = (capped.traceEvents ?? []) as Array<{
    toolCall?: { error?: string };
  }>;
  assert.equal(
    cappedEvent?.toolCall?.error,
    `${"e".repeat(2_000)}…[truncated 48000 chars]`,
  );
  assert.ok(JSON.stringify(cappedEvent).length < 2_300);
  assert.equal(toToolCallTrace(capped.toolCalls?.[0])?.error, longError);
});

test("the waiting-for-approval write keeps the retrieval profile fields", () => {
  const retrieval = {
    embeddingProfileId: "profile-1",
    vectorStrategy: "ann_hnsw" as const,
    annIndexUsed: "idx",
    citations: [{ id: "c1" }],
    availableCitations: [{ id: "c1" }, { id: "c2" }],
  };
  const run = createRun({ status: "waiting_for_approval" });
  const snapshot: ChatRunSnapshot = {
    finishReason: "tool_confirmation_requested",
    retrieval,
  };

  assert.deepEqual(
    testExports.buildSnapshotMetadata({ run, snapshot }).retrieval,
    retrieval,
  );
  for (const metadata of [
    buildAssistantMessageConfirmationMetadata({
      currentMetadata: {},
      run,
      snapshot,
    }),
    buildAssistantMessageSnapshotMetadata({
      currentMetadata: {},
      run,
      snapshot,
    }),
  ]) {
    assert.deepEqual(metadata.retrieval, retrieval);
  }
});

test("message projections read retrieval from older rows' top-level citations", () => {
  const run = createRun({ status: "failed" });
  const snapshot = {
    citations: [{ id: "c1" }],
    availableCitations: [{ id: "c1" }, { id: "c2" }],
  } as ChatRunSnapshot;
  const expected = {
    citations: [{ id: "c1" }],
    availableCitations: [{ id: "c1" }, { id: "c2" }],
  };

  assert.deepEqual(
    testExports.buildSnapshotMetadata({ run, snapshot }).retrieval,
    expected,
  );
  assert.deepEqual(
    buildAssistantMessageSnapshotMetadata({
      currentMetadata: {},
      run,
      snapshot,
    }).retrieval,
    expected,
  );
  assert.deepEqual(
    testExports.buildSnapshotMetadata({ run, snapshot: {} }).retrieval,
    { citations: [], availableCitations: [] },
  );
});

for (const { status, code, error } of [
  {
    status: "cancelled" as const,
    code: "CLIENT_CANCELLED",
    error: "Stopped by the user.",
  },
  {
    status: "failed" as const,
    code: "CHAT_RUN_FAILED",
    error: "Tool execution failed.",
  },
]) {
  test(`a ${status} run is committed with no tool left running`, async () => {
    const run = createRun({ assistantMessageId: null });
    const running = {
      toolCallId: "call-1",
      tool: "execute",
      status: "running" as const,
    };
    let committed: Parameters<
      Parameters<typeof persistTerminalFailure>[0]["finishRun"]
    >[0]["snapshot"];

    await persistTerminalFailure({
      run,
      status,
      assistantMessageId: null,
      findRunById: async () => run,
      snapshot: {
        traceParts: [
          {
            id: "tool:call-1",
            kind: "tool",
            order: 0,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            ...running,
          },
        ],
      },
      contentError: new ContentError(500, code, "Run ended"),
      appendRunEvent: async () => {},
      finishRun: async (input) => {
        committed = input.snapshot;
        return { ...run, status };
      },
    });

    assert.partialDeepStrictEqual(committed?.traceParts, [
      { status: "error", error },
    ]);
  });
}
