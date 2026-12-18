import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AIMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { Command, MemorySaver } from "@langchain/langgraph";
import { createDeepAgent, StateBackend } from "deepagents";
import type { CurrentPageWant } from "@sourceweft/contracts/on-screen";
import { ScriptedChatModel } from "../../test/chat-model";
import type { V3RunStream } from "../threads/agent/turn/v3-protocol";

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
vi.mock("../sources/storage", async () =>
  (await import("../../test/fake-content-storage")).fakeContentStorage(store),
);

import { loadCapture as loadStoredCapture, saveCapture } from "./captures";
import { createReadCurrentPageTool, isCurrentPageInterruptValue } from "./tool";
import { commandResumeFromToolApprovalResume } from "../threads/agent/turn/hitl-handler";
import { normalizeToolOutputForObservability } from "../threads/agent/turn/output-normalizer";
import { toolApprovalResumeSchema } from "@sourceweft/contracts";
import { logger } from "../../shared/logger";

const owner = { workspaceId: "ws-1", threadId: "thread-1", userId: "user-1" };

function pages(text: string) {
  return [
    {
      url: "https://www.producthunt.com/?ref=abc",
      title: "Product Hunt",
      text,
      kind: "page" as const,
      truncated: false,
    },
  ];
}

async function upload(toolCallId: string, text: string) {
  return (
    await saveCapture({
      ...owner,
      toolCallId,
      body: Buffer.from(JSON.stringify(pages(text))),
      contentType: "application/json",
    })
  ).captureId;
}

/**
 * Calls read_current_page once per entry in `wants`, then answers. Decided
 * from the conversation alone, so a rebuilt assembly continues the script.
 */
function modelCalling(wants: CurrentPageWant[]) {
  return new ScriptedChatModel((messages) => {
    const done = messages.filter((message) => message instanceof ToolMessage);
    const want = wants[done.length];
    if (!want) return new AIMessage({ content: "answered" });
    return new AIMessage({
      content: "",
      tool_calls: [
        {
          id: `call_${done.length + 1}`,
          name: "read_current_page",
          args: { want, reason: "to answer your question" },
        },
      ],
    });
  });
}

function setup(
  options: { wants?: CurrentPageWant[]; calls?: CurrentPageWant[] } = {},
) {
  const checkpointer = new MemorySaver();
  const config = { configurable: { thread_id: `t_${Math.random()}` } };
  const markUsed = vi.fn(async () => {});
  const loadCapture = vi.fn(loadStoredCapture);
  // Each run assembles the agent again, as a resumed worker run does.
  const assemble = () =>
    createDeepAgent({
      model: modelCalling(options.calls ?? ["text"]),
      tools: [
        createReadCurrentPageTool({
          owner,
          wants: options.wants ?? ["text"],
          markUsed,
          loadCapture,
        }),
      ],
      backend: new StateBackend(),
      checkpointer,
    });
  async function run(input: unknown) {
    const agent = assemble();
    const stream = (await agent.streamEvents(
      input as never,
      {
        ...config,
        version: "v3",
      } as never,
    )) as unknown as V3RunStream;
    for await (const _event of stream) {
      /* drain */
    }
    const state = (await agent.getState(config)) as {
      values: { messages: BaseMessage[] };
    };
    return { stream, messages: state.values.messages };
  }
  return {
    markUsed,
    loadCapture,
    start: () => run({ messages: [{ role: "user", content: "summarize it" }] }),
    resume: (
      currentPage: Parameters<
        typeof commandResumeFromToolApprovalResume
      >[0]["currentPage"],
    ) =>
      run(
        new Command({
          resume: commandResumeFromToolApprovalResume({
            decisions: [],
            currentPage,
          }),
        }),
      ),
  };
}

function toolResults(messages: BaseMessage[]) {
  return messages
    .filter((message): message is ToolMessage => message instanceof ToolMessage)
    .map((message) => String(message.content));
}

beforeEach(() => {
  store.objects.clear();
});

describe("read_current_page", () => {
  it("pauses with only what to read and why, doing nothing before the pause", async () => {
    const turn = setup();
    const { stream } = await turn.start();
    expect(stream.interrupted).toBe(true);
    const value = stream.interrupts[0]?.payload;
    expect(isCurrentPageInterruptValue(value)).toBe(true);
    expect(value).toEqual({
      type: "current_page",
      toolCallId: "call_1",
      want: "text",
      reason: "to answer your question",
    });
    expect(turn.loadCapture).not.toHaveBeenCalled();
    expect(turn.markUsed).not.toHaveBeenCalled();
  });

  it("resumes with the page read from its capture", async () => {
    const turn = setup();
    const paused = await turn.start();
    const captureId = await upload("call_1", "Top product: Widget");
    const { stream, messages } = await turn.resume({
      status: "ok",
      captureId,
      interruptId: paused.stream.interrupts[0]?.interruptId,
    });
    expect(stream.interrupted).toBe(false);
    const [result] = toolResults(messages);
    expect(result).toMatch(/^\{"type":"current_page_result"/);
    expect(result).toContain("Top product: Widget");
    expect(turn.markUsed).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)?.content).toBe("answered");
  });

  it("a capture that cannot be found reads as failed", async () => {
    const turn = setup();
    await turn.start();
    const { messages } = await turn.resume({
      status: "ok",
      captureId: "missing",
    });
    expect(toolResults(messages)).toEqual([
      expect.stringMatching(/^read_current_page: failed\./),
    ]);
    expect(turn.markUsed).not.toHaveBeenCalled();
  });

  it("another call's capture is not read", async () => {
    const turn = setup();
    await turn.start();
    const captureId = await upload("call_other", "not this one");
    const { messages } = await turn.resume({ status: "ok", captureId });
    expect(toolResults(messages)).toEqual([
      expect.stringMatching(/^read_current_page: failed\./),
    ]);
  });

  it("a declined read returns the status and loads nothing", async () => {
    const turn = setup();
    await turn.start();
    await upload("call_1", "uploaded anyway");
    const { messages } = await turn.resume({ status: "declined" });
    expect(toolResults(messages)).toEqual([
      expect.stringMatching(/^read_current_page: declined\./),
    ]);
    expect(turn.loadCapture).not.toHaveBeenCalled();
  });

  it("a second read in one turn says it was already read", async () => {
    const turn = setup({ calls: ["text", "text"] });
    await turn.start();
    const captureId = await upload("call_1", "first read");
    const { stream, messages } = await turn.resume({ status: "ok", captureId });
    // The second call did not pause again: it was answered at once.
    expect(stream.interrupted).toBe(false);
    const results = toolResults(messages);
    expect(results).toHaveLength(2);
    expect(results[1]).toMatch(/^read_current_page: already read\./);
  });

  it("a failed read does not count toward the limit", async () => {
    const turn = setup({ calls: ["text", "text"] });
    await turn.start();
    const { stream } = await turn.resume({ status: "page_changed" });
    expect(stream.interrupted).toBe(true);
  });

  it("a kind this turn does not allow is unsupported, without pausing", async () => {
    const turn = setup({ wants: ["text"], calls: ["screenshot"] });
    const { stream, messages } = await turn.start();
    expect(stream.interrupted).toBe(false);
    expect(toolResults(messages)).toEqual([
      expect.stringMatching(/^read_current_page: unsupported\./),
    ]);
  });

  it("run request and message records hold no page text", async () => {
    const SENTINEL = "SENTINEL_7f3c_PAGE_TEXT";
    const logged: unknown[] = [];
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      }),
    );
    try {
      const turn = setup();
      const paused = await turn.start();
      const captureId = await upload("call_1", `Top: ${SENTINEL}`);
      // What the client sends, and the run stores as its request.
      const resume = toolApprovalResumeSchema.parse({
        currentPage: {
          status: "ok",
          captureId,
          interruptId: paused.stream.interrupts[0]?.interruptId,
        },
      });
      const { messages } = await turn.resume(resume.currentPage);
      const toolMessage = messages.find(
        (message): message is ToolMessage => message instanceof ToolMessage,
      );
      // The model did get the page.
      expect(String(toolMessage?.content)).toContain(SENTINEL);
      // The message record keeps what the stream handler stores for it.
      const record = normalizeToolOutputForObservability(
        "read_current_page",
        toolMessage,
        { want: "text", reason: "to answer your question" },
      );
      expect(record).toEqual({
        type: "current_page_result",
        status: "ok",
        pages: [
          {
            title: "Product Hunt",
            url: "https://www.producthunt.com/",
            chars: `Top: ${SENTINEL}`.length,
          },
        ],
      });
      for (const kept of [resume, record, logged]) {
        expect(JSON.stringify(kept)).not.toContain(SENTINEL);
      }
      // A log line says only how it went, what kind, and how big.
      expect(logged).toContainEqual([
        "read_current_page finished",
        { status: "ok", kind: "text", chars: `Top: ${SENTINEL}`.length },
      ]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
