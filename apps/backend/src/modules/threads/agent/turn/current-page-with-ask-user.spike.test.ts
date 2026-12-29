/**
 * #793: the model may call `askUser` and `read_current_page` in the same step.
 * The runner parks on the page read first (`runner.ts`, page-read routing
 * before askUser). This proves the question is not lost on the way: the page
 * read resumes alone, the question then pauses the turn again, and the page
 * read ran past its `interrupt()` exactly once, so its one-shot capture is
 * taken once and its result survives the question's resume.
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
import { interruptsToLegacyUpdatesPayload } from "./v3-protocol";
import { extractAskUserInterrupts } from "./ask-user-stream-handler";
import {
  extractCurrentPageInterrupts,
  payloadHasCurrentPageInterrupt,
} from "./current-page-stream-handler";

function scriptedModel() {
  return new ScriptedChatModel((messages) => {
    if (messages.at(-1) instanceof ToolMessage) {
      const results = messages
        .filter((m): m is ToolMessage => m instanceof ToolMessage)
        .map((m) => String(m.content))
        .sort();
      return new AIMessage({ content: `got ${results.join(" + ")}` });
    }
    return new AIMessage({
      content: "",
      tool_calls: [
        {
          id: "call_page",
          name: "read_current_page",
          args: { want: "text", reason: "to answer" },
        },
        {
          id: "call_ask",
          name: "askUser",
          args: { question: "Which part?" },
        },
      ],
    });
  });
}

function assemble(checkpointer: MemorySaver, taken: string[]) {
  const readCurrentPage = tool(
    async (_args, config) => {
      const resumed = interrupt<
        unknown,
        { status: string; captureId?: string }
      >({
        type: "current_page",
        toolCallId: config.toolCall?.id ?? "call_page",
        want: "text",
        reason: "to answer",
      });
      // Stands for `takeCapture`: one read, then the capture is gone.
      taken.push(resumed.captureId ?? resumed.status);
      return `page:${resumed.captureId ?? "none"}`;
    },
    {
      name: "read_current_page",
      description: "Reads the page beside the side panel.",
      schema: z.object({ want: z.string(), reason: z.string() }),
    },
  );
  const askUser = tool(
    async (_args, config) => {
      const answer = interrupt<unknown, { status: string; answers?: string }>({
        type: "ask_user",
        toolCallId: config.toolCall?.id ?? "call_ask",
        questions: [{ question: "Which part?" }],
      });
      return `answer:${answer.answers ?? answer.status}`;
    },
    {
      name: "askUser",
      description: "Asks the user.",
      schema: z.object({ question: z.string() }),
    },
  );
  return createDeepAgent({
    model: scriptedModel(),
    tools: [readCurrentPage, askUser],
    backend: new StateBackend(),
    checkpointer,
  });
}

async function drain(stream: V3RunStream) {
  for await (const _event of stream) {
    /* drain */
  }
  return stream;
}

test("askUser and read_current_page in one step: the page read resumes first, the question is not lost", async () => {
  const checkpointer = new MemorySaver();
  const config = { configurable: { thread_id: `t_${Math.random()}` } };
  const taken: string[] = [];
  const run = (input: unknown) =>
    assemble(checkpointer, taken).streamEvents(
      input as never,
      {
        ...config,
        version: "v3",
      } as never,
    ) as unknown as Promise<V3RunStream>;

  const paused = await drain(
    await run({ messages: [{ role: "user", content: "this?" }] }),
  );
  assert.equal(paused.interrupted, true);
  const first = interruptsToLegacyUpdatesPayload(paused.interrupts);
  // The runner's routing: a page read is claimed first.
  assert.equal(payloadHasCurrentPageInterrupt(first), true);
  const [page] = extractCurrentPageInterrupts(first);
  assert.ok(page?.interruptId);

  // The web app answers the page read only.
  const afterPage = await drain(
    await run(
      new Command({
        resume: { [page.interruptId]: { status: "ok", captureId: "cap_1" } },
      }),
    ),
  );
  assert.deepEqual(taken, ["cap_1"]);
  // The question pauses the turn again, so the runner parks on it next.
  assert.equal(afterPage.interrupted, true);
  const second = interruptsToLegacyUpdatesPayload(afterPage.interrupts);
  assert.equal(payloadHasCurrentPageInterrupt(second), false);
  const [question] = extractAskUserInterrupts(second);
  assert.ok(question?.interruptId, "the askUser interrupt is still pending");

  const done = await drain(
    await run(
      new Command({
        resume: {
          [question.interruptId]: { status: "answered", answers: "intro" },
        },
      }),
    ),
  );
  assert.equal(done.interrupted, false);
  // The page read was not run again: its capture was taken once.
  assert.deepEqual(taken, ["cap_1"]);
  const state = (await assemble(checkpointer, []).getState(config)) as {
    values: { messages: BaseMessage[] };
  };
  assert.equal(
    state.values.messages.at(-1)?.content,
    "got answer:intro + page:cap_1",
  );
});
