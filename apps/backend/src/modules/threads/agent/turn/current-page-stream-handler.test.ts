import { describe, expect, it } from "vitest";
import { CURRENT_PAGE_FINISH_REASON } from "@sourceweft/contracts/on-screen";
import { createTurnRuntime } from "./turn-runtime";
import type { DeepAgentTurnEvent } from "./events";
import {
  extractCurrentPageInterrupts,
  handleCurrentPageStreamChunk,
  payloadHasCurrentPageInterrupt,
} from "./current-page-stream-handler";

const interruptPayload = {
  __interrupt__: [
    {
      id: "int_1",
      value: {
        type: "current_page",
        toolCallId: "call_1",
        want: "text",
        reason: "to summarize it",
      },
    },
    // An approval-shaped interrupt is not claimed here.
    { id: "int_2", value: { actionRequests: [], reviewConfigs: [] } },
  ],
};

async function collect(
  gen: AsyncGenerator<DeepAgentTurnEvent, { kind: string }>,
) {
  const events: DeepAgentTurnEvent[] = [];
  for (;;) {
    const next = await gen.next();
    if (next.done) return { events, result: next.value };
    events.push(next.value);
  }
}

describe("current-page stream handler", () => {
  it("recognises only page-read interrupts", () => {
    expect(payloadHasCurrentPageInterrupt(interruptPayload)).toBe(true);
    expect(
      payloadHasCurrentPageInterrupt({
        __interrupt__: [{ value: { type: "ask_user" } }],
      }),
    ).toBe(false);
    expect(extractCurrentPageInterrupts(interruptPayload)).toEqual([
      {
        interruptId: "int_1",
        value: {
          type: "current_page",
          toolCallId: "call_1",
          want: "text",
          reason: "to summarize it",
        },
      },
    ]);
  });

  it("emits the page-read request and parks the turn with its finish reason", async () => {
    const runtime = createTurnRuntime({
      prepared: { workspace: { id: "w1" }, thread: { id: "t1" } } as never,
    });
    const agent = {
      getState: async () => ({
        config: { configurable: { thread_id: "t1", checkpoint_id: "ckpt-1" } },
        next: ["tools"],
      }),
    } as never;
    const { events, result } = await collect(
      handleCurrentPageStreamChunk({
        agent,
        beforeInputCheckpoint: null,
        finalCheckpoint: null,
        payload: interruptPayload,
        runConfig: {} as never,
        runtime,
        threadId: "t1",
        userId: "u1",
        workspaceId: "w1",
      }),
    );
    const resultEvent = events.find((e) => e.type === "tool-call-result");
    expect(
      resultEvent?.type === "tool-call-result" && resultEvent.output,
    ).toEqual({
      type: "current_page_request",
      schemaVersion: 1,
      id: "page:int_1:call_1",
      toolCallId: "call_1",
      interruptId: "int_1",
      want: "text",
      reason: "to summarize it",
    });
    expect(resultEvent?.type === "tool-call-result" && resultEvent.tool).toBe(
      "read_current_page",
    );
    const end = events.find((e) => e.type === "tool-call-end");
    expect(end?.type === "tool-call-end" && end.status).toBe(
      "approval_requested",
    );
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.outcome.finishReason).toBe(
      CURRENT_PAGE_FINISH_REASON,
    );
    expect(
      done?.type === "done" &&
        done.outcome.agentCheckpoint.resume?.checkpointId,
    ).toBe("ckpt-1");
    expect(result.kind).toBe("done");
  });
});
