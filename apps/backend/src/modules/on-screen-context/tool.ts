import { interrupt } from "@langchain/langgraph";
import {
  AIMessage,
  HumanMessage,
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
import {
  CAPTURE_MAX_BYTES,
  loadCapture as loadStoredCapture,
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
 * Successful reads of `want` so far in this turn: the tool results since the
 * person's last message whose call asked for the same thing and that carried
 * page content. Read from the graph state, so it holds across the pause and
 * the rebuilt assembly that resumes it.
 */
function successfulReadsThisTurn(
  messages: readonly BaseMessage[],
  want: CurrentPageWant,
): number {
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (HumanMessage.isInstance(messages[index])) {
      start = index + 1;
      break;
    }
  }
  const turn = messages.slice(start);
  const wantByCallId = new Map<string, unknown>();
  for (const message of turn) {
    if (!AIMessage.isInstance(message)) continue;
    for (const call of message.tool_calls ?? []) {
      if (call.name === READ_CURRENT_PAGE_TOOL_NAME && call.id) {
        wantByCallId.set(call.id, (call.args as { want?: unknown }).want);
      }
    }
  }
  return turn.filter(
    (message) =>
      ToolMessage.isInstance(message) &&
      message.name === READ_CURRENT_PAGE_TOOL_NAME &&
      typeof message.content === "string" &&
      message.content.startsWith(RESULT_PREFIX) &&
      wantByCallId.get(message.tool_call_id) === want,
  ).length;
}

type LoadCapture = typeof loadStoredCapture;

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
  loadCapture?: LoadCapture;
}) {
  const loadCapture = input.loadCapture ?? loadStoredCapture;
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
      if (remainingReads(want, successfulReadsThisTurn(messages, want)) === 0) {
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
        const capture = await loadCapture({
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
