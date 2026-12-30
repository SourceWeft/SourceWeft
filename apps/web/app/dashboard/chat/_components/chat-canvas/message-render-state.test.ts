import assert from "node:assert/strict";
import { test } from "vitest";
import { defineAgentTool } from "@sourceweft/contracts/agent-tools";
import { registerAgentTools } from "@sourceweft/agent-tool-registry";
import { buildMessageRenderState } from "./message-render-state";
import type { CitationRecord, MessageVersion } from "./types";

const testRenderImageArtifactTool = defineAgentTool({
  id: "testRenderImageArtifact",
  name: "test_render_image_artifact",
  domain: "artifact",
  capabilities: ["artifact", "generated_image_artifact"],
  activation: {
    default: "off",
    userControl: "none",
    skill: {
      declarable: false,
      activates: false,
    },
  },
  slash: {
    displayName: "Test render image artifact",
  },
});

registerAgentTools([testRenderImageArtifactTool]);

function citation(overrides: Partial<CitationRecord> = {}): CitationRecord {
  return {
    citation: "[1]",
    sourceId: "source_1",
    sourceTitle: "Source One",
    documentId: "doc_1",
    chunkId: "chunk_1",
    chunkNo: 1,
    score: 0.9,
    excerpt: "first excerpt",
    ...overrides,
  };
}

function assistantVersion(
  overrides: Partial<MessageVersion> = {},
): MessageVersion {
  return {
    id: "message_1",
    content: "Final answer",
    createdAt: "2026-01-01T00:00:00.000Z",
    renderBlocks: [{ id: "block_text_1", text: "Final answer", type: "text" }],
    ...overrides,
  };
}

test("buildMessageRenderState exposes explicit assistant render fields", () => {
  const state = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: assistantVersion({
      citations: [citation()],
      threadRun: { status: "completed" },
    }),
  });

  assert.equal(state.role, "assistant");
  assert.equal(state.status, "completed");
  assert.equal(state.text, "Final answer");
  assert.deepEqual(state.bodyBlocks, [
    { id: "block_text_1", text: "Final answer", type: "text" },
  ]);
  assert.equal(state.citations.length, 1);
});

test("buildMessageRenderState keeps bottom loading visible during paused text output", () => {
  const state = buildMessageRenderState({
    isAssistantStreaming: true,
    role: "assistant",
    version: assistantVersion({
      isTextPaused: true,
      threadRun: { status: "running" },
    }),
  });

  assert.equal(state.shouldShowBottomLoading, true);
});

test("buildMessageRenderState hides bottom loading while waiting for approval", () => {
  const state = buildMessageRenderState({
    isAssistantStreaming: true,
    role: "assistant",
    version: assistantVersion({
      isTextPaused: true,
      threadRun: { status: "waiting_for_approval" },
    }),
  });

  assert.equal(state.shouldShowBottomLoading, false);
});

test("buildMessageRenderState revision changes when citation content changes", () => {
  const baseVersion = assistantVersion({
    citations: [citation({ excerpt: "first excerpt" })],
    threadRun: { status: "completed" },
  });
  const nextVersion = assistantVersion({
    citations: [citation({ excerpt: "updated excerpt" })],
    threadRun: { status: "completed" },
  });

  const base = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: baseVersion,
  });
  const next = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: nextVersion,
  });

  assert.notEqual(base.renderRevision, next.renderRevision);
});

test("buildMessageRenderState keeps generated artifact blocks and activity tool calls separate", () => {
  const state = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: assistantVersion({
      content: "![generated image](sandbox:/image.png)",
      renderBlocks: [
        {
          artifactId: "artifact-1",
          artifactVersionId: "version-1",
          id: "block_artifact_1",
          placement: "terminal",
          producer: { kind: "main" },
          sequence: 1,
          sourceToolCallId: "tool_1",
          threadRunId: "run-1",
          type: "artifact_output",
        },
      ],
      toolCalls: [
        {
          id: "tool_1",
          tool: "test_render_image_artifact",
          input: {},
          output: null,
          latencyMs: 100,
          status: "completed",
          error: null,
        },
      ],
      traceParts: [
        {
          createdAt: "2026-06-01T00:00:00.000Z",
          id: "trace_tool_1",
          input: { prompt: "draw it" },
          kind: "tool",
          order: 1,
          status: "completed",
          tool: "test_render_image_artifact",
          toolCallId: "tool_1",
          updatedAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    }),
  });

  assert.deepEqual(state.bodyBlocks, [
    {
      artifactId: "artifact-1",
      artifactVersionId: "version-1",
      id: "block_artifact_1",
      placement: "terminal",
      producer: { kind: "main" },
      sequence: 1,
      sourceToolCallId: "tool_1",
      threadRunId: "run-1",
      type: "artifact_output",
    },
  ]);
  assert.equal(state.activityItems[0]?.type, "tool");
  assert.equal(
    state.activityItems[0]?.type === "tool"
      ? state.activityItems[0].toolCall.id
      : null,
    "tool_1",
  );
});

function assistantStatus(version: Partial<MessageVersion>) {
  return buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: { id: "m1", content: "", ...version } as MessageVersion,
  }).status;
}

test("a resolved approval does not keep reporting as waiting", () => {
  // The message keeps `finishReason: "tool_confirmation_requested"` forever,
  // even after the person approves and the run completes. Treating that reason
  // as "still paused" locked the composer for the rest of the thread — the next
  // message just queued behind a turn that had already finished.
  assert.equal(
    assistantStatus({
      finishReason: "tool_confirmation_requested",
      threadRun: { id: "run-1", status: "completed" },
    }),
    "completed",
  );
});

test("an approval still awaiting the person reports as waiting", () => {
  assert.equal(
    assistantStatus({
      finishReason: "tool_confirmation_requested",
      threadRun: { id: "run-1", status: "waiting_for_approval" },
    }),
    "waiting_for_approval",
  );
});

test("a parked askUser question reports as waiting despite a completed run", () => {
  // A question's run is recorded `completed` the moment it parks, because the
  // answer resumes through the replay route and opens a new run. The finish
  // reason is the only signal that the turn is not actually over.
  assert.equal(
    assistantStatus({
      finishReason: "user_question_requested",
      threadRun: { id: "run-1", status: "completed" },
    }),
    "waiting_for_approval",
  );
});

test("a turn paused for the page beside the panel reports as waiting", () => {
  assert.equal(
    assistantStatus({
      finishReason: "current_page_requested",
      threadRun: { id: "run-1", status: "completed" },
    }),
    "waiting_for_approval",
  );
});

function runningCommandVersion(
  overrides: Partial<MessageVersion>,
): MessageVersion {
  return assistantVersion({
    toolCalls: [
      {
        id: "call_1",
        tool: "execute",
        input: {},
        status: "running",
        output: null,
        latencyMs: null,
        error: null,
      },
    ],
    traceParts: [
      {
        id: "tool:call_1",
        kind: "tool",
        order: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        toolCallId: "call_1",
        tool: "execute",
        status: "running",
      },
    ],
    ...overrides,
  });
}

function commandStatus(version: MessageVersion) {
  const state = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version,
  });
  const item = state.activityItems.find((entry) => entry.type === "tool");
  assert.ok(item?.type === "tool");
  return {
    activity: item.toolCall.status,
    error: item.toolCall.error,
    raw: state.raw.toolCalls?.[0]?.status,
  };
}

test("a stopped run shows its unfinished tool as stopped, not running", () => {
  assert.deepEqual(
    commandStatus(runningCommandVersion({ isCancelled: true })),
    { activity: "error", error: "Stopped by the user.", raw: "error" },
  );
});

test("a failed run leaves no tool running", () => {
  const status = commandStatus(runningCommandVersion({ isError: true }));
  assert.equal(status.activity, "error");
  assert.equal(status.raw, "error");
});

test("a live run keeps its running tool", () => {
  const status = commandStatus(
    runningCommandVersion({
      threadRun: { idempotencyKey: "key", status: "running" },
    }),
  );
  assert.equal(status.activity, "running");
  assert.equal(status.raw, "running");
});
