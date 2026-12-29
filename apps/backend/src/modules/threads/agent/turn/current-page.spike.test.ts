/**
 * Step 1 gate for #793 PR 2: the `read_current_page` tool pauses with
 * `interrupt()` and its resume carries only a `captureId`. A resume is a new
 * worker run, so the agent (and the tool instance) is assembled again from
 * scratch; only the checkpointer is shared. This proves the interrupt raised
 * by one assembly's tool resumes inside another assembly's tool with the
 * resume value -- the same way the `askUser` spike proves it for questions.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  AIMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { Command, MemorySaver, interrupt } from "@langchain/langgraph";
import { createDeepAgent, StateBackend } from "deepagents";
import { z } from "zod";
import { ScriptedChatModel } from "../../../../test/chat-model";
import type { V3RunStream } from "./v3-protocol";

function scriptedModel() {
  return new ScriptedChatModel((messages) => {
    const last = messages.at(-1);
    if (last instanceof ToolMessage) {
      return new AIMessage({ content: `got ${String(last.content)}` });
    }
    return new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call_page",
          name: "read_current_page",
          args: { want: "text", reason: "to answer" },
        },
      ],
    });
  });
}

function assemble(checkpointer: MemorySaver, seen: string[]) {
  const readCurrentPage = tool(
    async () => {
      const resumed = interrupt<
        { type: string },
        { status: string; captureId?: string }
      >({ type: "current_page" });
      seen.push(resumed.captureId ?? resumed.status);
      return `capture:${resumed.captureId ?? "none"}`;
    },
    {
      name: "read_current_page",
      description: "Reads the page beside the side panel.",
      schema: z.object({ want: z.string(), reason: z.string() }),
    },
  );
  return createDeepAgent({
    model: scriptedModel(),
    tools: [readCurrentPage],
    backend: new StateBackend(),
    checkpointer,
  });
}

test("a tool interrupt resumes with a captureId after the assembly is rebuilt", async () => {
  const checkpointer = new MemorySaver();
  const config = { configurable: { thread_id: `t_${Math.random()}` } };
  const seenFirst: string[] = [];
  const first = assemble(checkpointer, seenFirst);
  const paused = (await first.streamEvents(
    { messages: [{ role: "user", content: "what is on the right?" }] },
    { ...config, version: "v3" } as never,
  )) as unknown as V3RunStream;
  for await (const _event of paused) {
    /* drain */
  }
  assert.equal(paused.interrupted, true);
  const interruptId = paused.interrupts[0]?.interruptId;
  assert.ok(interruptId, "the pause exposes an interrupt id");
  assert.deepEqual(seenFirst, [], "nothing ran past interrupt() before resume");

  // A different assembly: new agent, new tool instance, same checkpointer.
  const seenSecond: string[] = [];
  const second = assemble(checkpointer, seenSecond);
  const resumed = (await second.streamEvents(
    new Command({
      resume: { [interruptId]: { status: "ok", captureId: "cap_123" } },
    }),
    { ...config, version: "v3" } as never,
  )) as unknown as V3RunStream;
  for await (const _event of resumed) {
    /* drain */
  }
  assert.equal(resumed.interrupted, false);
  assert.deepEqual(seenSecond, ["cap_123"]);
  const state = (await second.getState(config)) as {
    values: { messages: BaseMessage[] };
  };
  const toolMessage = state.values.messages.find(
    (message): message is ToolMessage => message instanceof ToolMessage,
  );
  assert.equal(toolMessage?.content, "capture:cap_123");
  assert.equal(state.values.messages.at(-1)?.content, "got capture:cap_123");
});
