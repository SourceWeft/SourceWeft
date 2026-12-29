import { interrupt } from "@langchain/langgraph";
import {
  AIMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { tool, type ToolRuntime } from "@langchain/core/tools";
import {
  CURRENT_PAGE_RESULT_TYPE,
  READ_CURRENT_PAGE_TOOL_NAME,
  currentPageResumeSchema,
  type CurrentPageWant,
} from "@sourceweft/contracts/on-screen";
import { currentPageCaptureUploadSchema } from "@sourceweft/contracts";
import {
  READ_CURRENT_PAGE_TOOL_DESCRIPTION,
  formatPageFailure,
  formatPageResult,
  formatReadLimitReached,
  readCurrentPageInputSchema,
  remainingReads,
  type PageResultPage,
  type ReadCurrentPageInput,
} from "@sourceweft/on-screen-context";
import { logger } from "../../shared/logger";
import { isUserRequestMessage } from "../threads/agent/middleware/pinned-skill-message";
import {
  CAPTURE_MAX_BYTES,
  takeCapture as takeStoredCapture,
  type CaptureOwner,
} from "./captures";

/**
 * What `read_current_page` pauses the turn with. Only how it wants to read and
 * why: no url, no title. The stream handler turns it into the
 * `current_page_request` the web app answers.
 */
export type CurrentPageInterruptValue = {
  type: "current_page";
  toolCallId: string;
  want: CurrentPageWant;
  reason: string;
};

export function isCurrentPageInterruptValue(
  value: unknown,
): value is CurrentPageInterruptValue {
  const record = value as Partial<CurrentPageInterruptValue> | null;
  return (
    typeof record === "object" &&
    record !== null &&
    record.type === "current_page" &&
    typeof record.toolCallId === "string" &&
    readCurrentPageInputSchema.safeParse({
      want: record.want,
      reason: record.reason,
    }).success
  );
}

const capturedPagesSchema = currentPageCaptureUploadSchema.shape.pages;

const RESULT_PREFIX = `{"type":"${CURRENT_PAGE_RESULT_TYPE}"`;

/**
 * Reads of `want` this turn that count against its limit, as seen by the call
 * `toolCallId`. The turn starts at the person's last message (pinned skill
 * instructions are not one). Every earlier `read_current_page` call for the
 * same kind counts -- in an earlier step or earlier in the same step, finished
 * or not -- unless its result is a failure, which gives the read back. So two
 * calls in one model step cannot both read: the later one sees the earlier.
 * Read from the graph state, so it holds across the pause and the rebuilt
 * assembly that resumes it.
 */
export function readsUsedThisTurn(
  messages: readonly BaseMessage[],
  want: CurrentPageWant,
  toolCallId: string,
): number {
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isUserRequestMessage(messages[index])) {
      start = index + 1;
      break;
    }
  }
  const turn = messages.slice(start);
  const results = new Map<string, string>();
  for (const message of turn) {
    if (
      ToolMessage.isInstance(message) &&
      message.name === READ_CURRENT_PAGE_TOOL_NAME
    ) {
      results.set(
        message.tool_call_id,
        typeof message.content === "string" ? message.content : "",
      );
    }
  }
  let used = 0;
  for (const message of turn) {
    if (!AIMessage.isInstance(message)) continue;
    for (const call of message.tool_calls ?? []) {
      if (call.name !== READ_CURRENT_PAGE_TOOL_NAME) continue;
      if (call.id === toolCallId) return used;
      if ((call.args as { want?: unknown }).want !== want) continue;
      const result = call.id ? results.get(call.id) : undefined;
      if (result === undefined || result.startsWith(RESULT_PREFIX)) used += 1;
    }
  }
  return used;
}

type TakeCapture = typeof takeStoredCapture;

/**
 * The backend of `read_current_page` (#793 PR 2). Nothing with a side effect
 * happens before `interrupt()`: the body re-runs from the top on resume. After
 * the resume it reads the capture the web app uploaded for this very call and
 * returns it wrapped by `formatPageResult`; any failure is a status, never a
 * retry or another method. Logs say only the status, the kind and the size.
 */
export function createReadCurrentPageTool(input: {
  owner: CaptureOwner;
  /** What this turn may ask for (`currentPageReadForTurn`). */
  wants: readonly CurrentPageWant[];
  /** Marks the chat as having had page content in it (#810 outward gate). */
  markUsed: () => Promise<void>;
  /** Reads the uploaded capture once (see `takeCapture`). */
  takeCapture?: TakeCapture;
}) {
  const takeCapture = input.takeCapture ?? takeStoredCapture;
  const finish = (
    status: string,
    want: CurrentPageWant,
    chars: number,
    result: string,
  ) => {
    logger.info("read_current_page finished", { status, kind: want, chars });
    return result;
  };

  return tool(
    async ({ want, reason }: ReadCurrentPageInput, runtime: ToolRuntime) => {
      const toolCallId = runtime.toolCall?.id ?? runtime.toolCallId ?? "";
      if (!input.wants.includes(want)) {
        return finish("unsupported", want, 0, formatPageFailure("unsupported"));
      }
      const messages =
        (runtime.state as { messages?: BaseMessage[] } | undefined)?.messages ??
        [];
      if (
        remainingReads(want, readsUsedThisTurn(messages, want, toolCallId)) ===
        0
      ) {
        return finish("already_read", want, 0, formatReadLimitReached(want));
      }

      const resumed = currentPageResumeSchema.safeParse(
        interrupt<CurrentPageInterruptValue, unknown>({
          type: "current_page",
          toolCallId,
          want,
          reason,
        }),
      );
      if (!resumed.success) {
        return finish("failed", want, 0, formatPageFailure("failed"));
      }
      if (resumed.data.status !== "ok") {
        const status = resumed.data.status;
        return finish(status, want, 0, formatPageFailure(status));
      }

      let pages: PageResultPage[] | null = null;
      try {
        const capture = await takeCapture({
          ...input.owner,
          toolCallId,
          captureId: resumed.data.captureId,
          maxBytes: CAPTURE_MAX_BYTES,
        });
        const parsed = capture
          ? capturedPagesSchema.safeParse(JSON.parse(capture.body.toString()))
          : null;
        pages = parsed?.success ? parsed.data : null;
      } catch {
        pages = null;
      }
      if (!pages) {
        return finish("failed", want, 0, formatPageFailure("failed"));
      }
      // Page content enters the conversation now: outward sends need approval
      // from here on. If the mark cannot be written the read does not happen.
      try {
        await input.markUsed();
      } catch {
        return finish("failed", want, 0, formatPageFailure("failed"));
      }
      const chars = pages.reduce((sum, page) => sum + page.text.length, 0);
      return finish("ok", want, chars, formatPageResult(pages));
    },
    {
      name: READ_CURRENT_PAGE_TOOL_NAME,
      description: READ_CURRENT_PAGE_TOOL_DESCRIPTION,
      schema: readCurrentPageInputSchema,
    },
  );
}
