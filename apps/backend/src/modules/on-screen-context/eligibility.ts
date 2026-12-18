import {
  CURRENT_PAGE_WANT_KINDS,
  type CurrentPageWant,
  type OnScreenSidePanel,
} from "@sourceweft/contracts/on-screen";
import type { ToolApprovalResume } from "@sourceweft/contracts";
import { markBrowserUsed } from "../browser/turn";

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
 * reads the page. Only a successful read marks the chat; a declined or failed
 * one brought no page content in.
 *
 * Not best-effort: if the mark cannot be written the turn fails rather than
 * continue with page text and ungated outward tools.
 */
export async function markPageReadBeforeResume(
  input: { threadId: string; resume: ToolApprovalResume | null | undefined },
  deps: { markBrowserUsed: (threadId: string) => Promise<void> } = {
    markBrowserUsed,
  },
): Promise<boolean> {
  if (input.resume?.currentPage?.status !== "ok") return false;
  await deps.markBrowserUsed(input.threadId);
  return true;
}
