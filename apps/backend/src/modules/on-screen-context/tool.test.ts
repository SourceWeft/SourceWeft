import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AIMessage,
  HumanMessage,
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

import { saveCapture, takeCapture as takeStoredCapture } from "./captures";
import {
  createReadCurrentPageTool,
  isCurrentPageInterruptValue,
  readsUsedThisTurn,
} from "./tool";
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
 * `parallel` puts every call in one model step instead.
 */
function modelCalling(wants: CurrentPageWant[], parallel = false) {
  return new ScriptedChatModel((messages) => {
    const done = messages.filter((message) => message instanceof ToolMessage);
    if (parallel) {
      if (done.length > 0) return new AIMessage({ content: "answered" });
      return new AIMessage({
        content: "",
        tool_calls: wants.map((want, index) => ({
          id: `call_${index + 1}`,
          name: "read_current_page",
          args: { want, reason: "to answer your question" },
        })),
      });
    }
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
  options: {
    wants?: CurrentPageWant[];
    calls?: CurrentPageWant[];
    parallel?: boolean;
  } = {},
) {
  const checkpointer = new MemorySaver();
  const config = { configurable: { thread_id: `t_${Math.random()}` } };
  const markUsed = vi.fn(async () => {});
  const takeCapture = vi.fn(takeStoredCapture);
  // Each run assembles the agent again, as a resumed worker run does.
  const assemble = (bound: boolean) =>
    createDeepAgent({
      model: modelCalling(options.calls ?? ["text"], options.parallel),
      tools: bound
        ? [
            createReadCurrentPageTool({
              owner,
              wants: options.wants ?? ["text"],
              markUsed,
              takeCapture,
            }),
          ]
        : [],
      backend: new StateBackend(),
      checkpointer,
    });
  let pausedAt: Record<string, unknown> | null = null;
  async function run(
    input: unknown,
    runConfig: { configurable: Record<string, unknown> } = config,
    bound = true,
  ) {
    const agent = assemble(bound);
    const stream = (await agent.streamEvents(
      input as never,
      {
        ...runConfig,
        version: "v3",
      } as never,
    )) as unknown as V3RunStream;
    for await (const _event of stream) {
      /* drain */
    }
    const state = (await agent.getState(config)) as {
      values: { messages: BaseMessage[] };
      config: { configurable: Record<string, unknown> };
    };
    if (stream.interrupted) pausedAt = state.config.configurable;
    return { stream, messages: state.values.messages };
  }
  type PageResume = Parameters<
    typeof commandResumeFromToolApprovalResume
  >[0]["currentPage"];
  const command = (currentPage: PageResume) =>
    new Command({
      resume: commandResumeFromToolApprovalResume({
        decisions: [],
        currentPage,
      }),
    });
  return {
    markUsed,
    takeCapture,
    start: () => run({ messages: [{ role: "user", content: "summarize it" }] }),
    resume: (currentPage: PageResume) => run(command(currentPage)),
    /** The tool is no longer bound when the turn resumes. */
    resumeUnbound: (currentPage: PageResume) =>
      run(command(currentPage), config, false),
    /**
     * Resumes again from the pause itself, as a run retry (or the same
     * resume sent twice) does: the worker forks from the parked checkpoint.
     */
    resumeFromPause: (currentPage: PageResume) => {
      if (!pausedAt) throw new Error("the turn never paused");
      return run(command(currentPage), { configurable: { ...pausedAt } });
    },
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
    expect(turn.takeCapture).not.toHaveBeenCalled();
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
    expect(turn.takeCapture).not.toHaveBeenCalled();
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
  it("two text reads in one model step pause once", async () => {
    const turn = setup({ calls: ["text", "text"], parallel: true });
    const paused = await turn.start();
    expect(paused.stream.interrupts).toHaveLength(1);
    expect(paused.stream.interrupts[0]?.payload).toMatchObject({
      toolCallId: "call_1",
    });
    const captureId = await upload("call_1", "first read");
    const { stream, messages } = await turn.resume({
      status: "ok",
      captureId,
      interruptId: paused.stream.interrupts[0]?.interruptId,
    });
    expect(stream.interrupted).toBe(false);
    const results = toolResults(messages);
    expect(results).toHaveLength(2);
    expect(results.filter((r) => r.includes("first read"))).toHaveLength(1);
    expect(
      results.filter((r) => /^read_current_page: already read\./.test(r)),
    ).toHaveLength(1);
    expect(turn.markUsed).toHaveBeenCalledTimes(1);
  });

  it("the same resume sent twice and a run retry do not read the page twice", async () => {
    const SENTINEL = "SENTINEL_once_only";
    const turn = setup();
    const paused = await turn.start();
    const captureId = await upload("call_1", SENTINEL);
    const resume = {
      status: "ok" as const,
      captureId,
      interruptId: paused.stream.interrupts[0]?.interruptId,
    };
    const first = await turn.resume(resume);
    expect(toolResults(first.messages)[0]).toContain(SENTINEL);
    // A retry of the run (or the same resume again) starts from the pause.
    const again = await turn.resumeFromPause(resume);
    expect(toolResults(again.messages)).toEqual([
      expect.stringMatching(/^read_current_page: failed\./),
    ]);
    expect(store.objects.size).toBe(0);
    expect(turn.markUsed).toHaveBeenCalledTimes(1);
  });

  it("a turn resumed after the tool stopped being bound gives no page text", async () => {
    const SENTINEL = "SENTINEL_shared_meanwhile";
    const turn = setup();
    const paused = await turn.start();
    const captureId = await upload("call_1", SENTINEL);
    const { stream, messages } = await turn.resumeUnbound({
      status: "ok",
      captureId,
      interruptId: paused.stream.interrupts[0]?.interruptId,
    });
    expect(stream.interrupted).toBe(false);
    expect(turn.takeCapture).not.toHaveBeenCalled();
    expect(turn.markUsed).not.toHaveBeenCalled();
    expect(JSON.stringify(messages)).not.toContain(SENTINEL);
    const toolMessage = messages.find(
      (message): message is ToolMessage => message instanceof ToolMessage,
    );
    // The paused call is recorded as a failed read.
    expect(
      normalizeToolOutputForObservability("read_current_page", toolMessage),
    ).toEqual({ type: "current_page_result", status: "failed", pages: [] });
  });
});

describe("readsUsedThisTurn", () => {
  const call = (id: string, want: CurrentPageWant) => ({
    id,
    name: "read_current_page",
    args: { want, reason: "r" },
  });
  const step = (...calls: ReturnType<typeof call>[]) =>
    new AIMessage({ content: "", tool_calls: calls });
  const result = (id: string, content: string) =>
    new ToolMessage({ tool_call_id: id, name: "read_current_page", content });
  const ok = '{"type":"current_page_result","pages":[]}';
  const user = new HumanMessage("summarize it");

  it("an earlier call in the same step counts, a later one does not", () => {
    const messages = [user, step(call("a", "text"), call("b", "text"))];
    expect(readsUsedThisTurn(messages, "text", "a")).toBe(0);
    expect(readsUsedThisTurn(messages, "text", "b")).toBe(1);
  });

  it("only failed reads give the read back; other kinds do not count", () => {
    const messages = [
      user,
      step(call("a", "text")),
      result("a", "read_current_page: page_changed. The page changed."),
      step(call("t", "tabs")),
      result("t", ok),
      step(call("b", "text")),
    ];
    expect(readsUsedThisTurn(messages, "text", "b")).toBe(0);
    expect(readsUsedThisTurn(messages, "tabs", "x")).toBe(1);
  });

  it("a successful read in an earlier step counts", () => {
    const messages = [
      user,
      step(call("a", "text")),
      result("a", ok),
      step(call("b", "text")),
    ];
    expect(readsUsedThisTurn(messages, "text", "b")).toBe(1);
  });

  it("a pinned skill message does not start a new turn", () => {
    const pinned = new HumanMessage({
      content: "skill instructions",
      additional_kwargs: { lc_source: "pinned_skill" },
    });
    const messages = [
      user,
      step(call("a", "text")),
      result("a", ok),
      pinned,
      step(call("b", "text")),
    ];
    expect(readsUsedThisTurn(messages, "text", "b")).toBe(1);
    // The person's next message does.
    expect(
      readsUsedThisTurn(
        [...messages, new HumanMessage("and now?"), step(call("c", "text"))],
        "text",
        "c",
      ),
    ).toBe(0);
  });

  it("screenshots count the same way", () => {
    const messages = [
      user,
      step(call("a", "screenshot"), call("b", "screenshot")),
      step(call("c", "screenshot")),
    ];
    expect(readsUsedThisTurn(messages, "screenshot", "c")).toBe(2);
  });
});
