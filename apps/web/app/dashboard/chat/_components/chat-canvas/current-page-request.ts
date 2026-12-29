import type {
  CurrentPageCaptureUpload,
  CurrentPageCaptureUploadResponse,
  PageReadResultMessage,
  ToolApprovalResume,
} from "@sourceweft/contracts";
import type {
  CurrentPageRequest,
  CurrentPageWant,
  PageReadKind,
  PageReadStatus,
} from "@sourceweft/contracts/on-screen";
import { toObjectRecord } from "../../../../../lib/records";
import type { ToolCallRecord } from "./types";

/**
 * A `read_current_page` call waiting on the last assistant turn (#793). Like an
 * askUser question it is a pause for the person, not an approval: it resumes
 * with `{ decisions: [], currentPage }`.
 */
export type CurrentPageItem = {
  request: CurrentPageRequest;
  assistantMessageId: string;
  threadRunId: string | null;
  /** The client key of the run that paused; null when not known. */
  runKey: string | null;
  toolCall: ToolCallRecord;
};

/**
 * Only the page instance that started the turn reads by itself, once per
 * call, and only what its side panel can read. Everywhere else -- after a
 * reload, on another device, in a reopened panel -- the person is asked.
 */
export function shouldReadAutomatically(input: {
  item: CurrentPageItem;
  sentHere: ReadonlySet<string>;
  handled: ReadonlySet<string>;
  canRead: readonly PageReadKind[];
}): boolean {
  const { item } = input;
  return (
    item.runKey !== null &&
    input.sentHere.has(item.runKey) &&
    !input.handled.has(item.request.toolCallId) &&
    input.canRead.includes(item.request.want)
  );
}

/** The resume for a request, echoing its interrupt so the right one resumes. */
export function currentPageResume(
  item: CurrentPageItem,
  answer:
    | { status: "ok"; captureId: string }
    | { status: Exclude<PageReadStatus, "ok"> },
): ToolApprovalResume {
  const interruptId = item.request.interruptId;
  return {
    decisions: [],
    currentPage: {
      ...answer,
      ...(interruptId ? { interruptId } : {}),
    },
  };
}

export function skipCurrentPage(item: CurrentPageItem): ToolApprovalResume {
  return currentPageResume(item, { status: "declined" });
}

export type CurrentPageOutcome =
  | { kind: "resume"; resume: ToolApprovalResume }
  /** The side panel did not answer: offer the card. */
  | { kind: "no_answer" }
  /** The server no longer waits on this call: nothing to resume. */
  | { kind: "not_waiting" };

function uploadFailureStatus(error: unknown) {
  const record = toObjectRecord(error);
  if (record?.code === "CURRENT_PAGE_NOT_WAITING") return null;
  return record?.status === 413 ? ("too_large" as const) : ("failed" as const);
}

/**
 * Reads the pinned page through the extension, stores what came back with the
 * conversation, and says how to resume. A failure is reported, never retried
 * another way.
 */
export async function readCurrentPage(input: {
  item: CurrentPageItem;
  pinId: string;
  read: (request: {
    pinId: string;
    want: CurrentPageWant;
  }) => Promise<PageReadResultMessage | null>;
  upload: (
    capture: CurrentPageCaptureUpload,
  ) => Promise<CurrentPageCaptureUploadResponse>;
}): Promise<CurrentPageOutcome> {
  const { item } = input;
  const result = await input.read({
    pinId: input.pinId,
    want: item.request.want,
  });
  if (!result) return { kind: "no_answer" };
  if (result.status !== "ok") {
    return {
      kind: "resume",
      resume: currentPageResume(item, { status: result.status }),
    };
  }
  try {
    const { captureId } = await input.upload({
      toolCallId: item.request.toolCallId,
      pages: result.pages,
    });
    return {
      kind: "resume",
      resume: currentPageResume(item, { status: "ok", captureId }),
    };
  } catch (error) {
    const status = uploadFailureStatus(error);
    return status
      ? { kind: "resume", resume: currentPageResume(item, { status }) }
      : { kind: "not_waiting" };
  }
}
