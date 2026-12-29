import {
  CURRENT_PAGE_WANT_KINDS,
  type CurrentPageWant,
  type OnScreen,
  type OnScreenSidePanel,
} from "@sourceweft/contracts/on-screen";
import type { ThreadOrigin, ToolApprovalResume } from "@sourceweft/contracts";
import {
  isPrivateAttendedTopLevelChat,
  markBrowserUsed,
} from "../browser/turn";
import { findActiveShareByTarget } from "../sharing/store";
import { hasCaptures } from "./captures";

/**
 * What `read_current_page` can return so far. A screenshot joins with its
 * image result (#793 Task 10); until then it is never offered.
 */
export const CURRENT_PAGE_TOOL_WANTS: ReadonlySet<string> = new Set([
  "text",
  "tabs",
]);

export type PageReadEligibility = {
  /** Whether `read_current_page` may be bound for the main agent this turn. */
  bound: boolean;
  /** The `want` values it may ask for; empty when not bound. */
  wants: CurrentPageWant[];
};

const NOT_BOUND: PageReadEligibility = { bound: false, wants: [] };

/**
 * Whether the main agent may read the page beside the side panel this turn
 * (Issue #793, design 5.2). The chat must meet #810's browser conditions
 * (`privateAttendedTopLevel`, from `isPrivateAttendedTopLevelChat`), the
 * request must come from the side panel, and there must be something the
 * panel can read that the tool can ask for. A screenshot is offered only when
 * the chosen model can see images. Sub-agents never get the tool: the caller
 * binds it on the root agent only, and a sub-agent chat is not top-level.
 */
export function pageReadEligibility(input: {
  onScreen: { sidePanel?: OnScreenSidePanel | null } | null;
  privateAttendedTopLevel: boolean;
  supportsImageInput: boolean;
}): PageReadEligibility {
  const sidePanel = input.onScreen?.sidePanel;
  if (!input.privateAttendedTopLevel || !sidePanel) return NOT_BOUND;
  const canRead = new Set<string>(sidePanel.canRead);
  const wants = CURRENT_PAGE_WANT_KINDS.filter(
    (want) =>
      canRead.has(want) && (want !== "screenshot" || input.supportsImageInput),
  );
  return wants.length > 0 ? { bound: true, wants } : NOT_BOUND;
}

/**
 * A page that was read is untrusted content now in the model's context, so the
 * chat is treated as having used a browser (#810): outward sends — web search
 * and fetch, connectors, MCP, model-provider calls, memory writes — need the
 * person's approval each time (design 5.5). Called for a resumed run BEFORE
 * the browser turn is resolved, so the gate applies to the very turn that
 * reads the page.
 *
 * Decided by the server's own record, not the client's word: once page text
 * was uploaded for this chat it is marked, whatever status the resume then
 * claims (an upload followed by "declined" still marks it). A claimed "ok"
 * marks it too -- with no capture the tool reads nothing, so that only makes
 * the chat stricter. Storage is consulted only for a page-read resume.
 *
 * Not best-effort: if the mark (or the lookup) fails, the turn fails rather
 * than continue with page text and ungated outward tools.
 */
export async function markPageReadBeforeResume(
  input: {
    workspaceId: string;
    threadId: string;
    resume: ToolApprovalResume | null | undefined;
  },
  deps: {
    markBrowserUsed: (threadId: string) => Promise<void>;
    hasCaptures: (scope: {
      workspaceId: string;
      threadId: string;
    }) => Promise<boolean>;
  } = { markBrowserUsed, hasCaptures },
): Promise<boolean> {
  const currentPage = input.resume?.currentPage;
  if (!currentPage) return false;
  const pageArrived =
    currentPage.status === "ok" ||
    (await deps.hasCaptures({
      workspaceId: input.workspaceId,
      threadId: input.threadId,
    }));
  if (!pageArrived) return false;
  await deps.markBrowserUsed(input.threadId);
  return true;
}

/**
 * The title of the page beside the panel (design 5.8) is only ever named to
 * the agent while `read_current_page` is bound. When the request already shows
 * the tool cannot be bound -- the chat is not this person's private, attended,
 * top-level chat (#810's rule), or the panel can read nothing the tool asks
 * for -- the title is dropped before the request is stored on the run or the
 * user message, keeping the rest of the side panel. Data minimization: a
 * title that cannot be used is not kept.
 *
 * Conservative: the turn's own tool filters (persona, command policy) are
 * decided later, so a title may still be kept that the turn then leaves
 * unused; it never reaches a prompt or a client view either way.
 */
export async function withoutUnusablePageTitle<
  T extends { onScreen?: OnScreen; unattended?: true },
>(
  request: T,
  chat: {
    userId: string;
    thread: {
      id: string;
      createdBy: string | null;
      visibility: "private" | "workspace" | "public_link";
      parentThreadId: string | null;
      origin: ThreadOrigin;
    };
  },
  deps: { hasShareLink: (threadId: string) => Promise<boolean> } = {
    hasShareLink: async (threadId) =>
      (await findActiveShareByTarget({
        targetType: "thread",
        targetId: threadId,
      })) !== null,
  },
): Promise<T> {
  const sidePanel = request.onScreen?.sidePanel;
  if (!sidePanel?.page) return request;
  const usable =
    sidePanel.canRead.some((kind) => CURRENT_PAGE_TOOL_WANTS.has(kind)) &&
    isPrivateAttendedTopLevelChat({
      userId: chat.userId,
      thread: chat.thread,
      unattended: request.unattended === true,
      // Decided per turn by the host's provider; a host-owned chat already
      // fails the rule above, so this only ever keeps more.
      replaceTools: false,
      hasShareLink: false,
    }) &&
    !(await deps.hasShareLink(chat.thread.id));
  if (usable) return request;
  const { page: _page, ...rest } = sidePanel;
  return { ...request, onScreen: { ...request.onScreen, sidePanel: rest } };
}
