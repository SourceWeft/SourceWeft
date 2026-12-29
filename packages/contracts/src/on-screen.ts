import { z } from "zod";

/**
 * What the extension's side panel can read back about the web page beside it
 * this turn (Issue #793). `tabs` covers reading several tabs the user picked
 * in the side panel at once; it is not a way for the agent to name a tab --
 * the user does that selection, never the request (design 5.3).
 */
export const PAGE_READ_KINDS = [
  "text",
  "screenshot",
  "pdf",
  "youtube",
  "tabs",
] as const;
export type PageReadKind = (typeof PAGE_READ_KINDS)[number];

const onScreenViewingKindSchema = z.enum([
  "artifact",
  "source",
  "workfile",
  "citation",
]);

/**
 * What the web app currently has open in preview. Only the identifier
 * travels over the wire; the server resolves it against the current user's
 * own access and fills in title, type, and (for a citation) its source and
 * location -- a client-supplied title would be unverified data pretending to
 * be fact (design 5.1).
 */
const onScreenViewingSchema = z.strictObject({
  kind: onScreenViewingKindSchema,
  id: z.string().trim().min(1).max(128),
});

/** The longest page title the agent is told, in UTF-16 code units. */
export const ON_SCREEN_PAGE_TITLE_MAX_CHARS = 200;

/**
 * A page title as the agent is told it: on one line, trimmed, and cut to
 * `ON_SCREEN_PAGE_TITLE_MAX_CHARS` without splitting a character. Empty when
 * nothing is left.
 */
export function normalizeOnScreenPageTitle(title: string): string {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (line.length <= ON_SCREEN_PAGE_TITLE_MAX_CHARS) return line;
  let cut = line.slice(0, ON_SCREEN_PAGE_TITLE_MAX_CHARS);
  // A lone high surrogate is half of a character cut in two.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/**
 * The extension's side panel, what this version of it can read back this
 * turn, and -- only when the person's consent and the site allow reading it
 * for the agent -- the title of the web page beside it (design 5.8). Never a
 * url: a title is a hint at what "this" is, the address stays with the
 * extension. The title is untrusted page text, normalised on parse; an empty
 * one is the same as no `page`.
 */
const onScreenSidePanelSchema = z
  .strictObject({
    version: z.literal(1),
    canRead: z.array(z.enum(PAGE_READ_KINDS)),
    page: z.strictObject({ title: z.string() }).optional(),
  })
  .transform(
    ({
      page,
      ...sidePanel
    }): {
      version: 1;
      canRead: PageReadKind[];
      page?: { title: string };
    } => {
      const title = page ? normalizeOnScreenPageTitle(page.title) : "";
      return title ? { ...sidePanel, page: { title } } : sidePanel;
    },
  );

/**
 * `viewing` and `sidePanel` are independent: a web-app preview and the
 * extension's side panel can each be present, absent, or both at once.
 */
export const onScreenSchema = z.strictObject({
  viewing: onScreenViewingSchema.optional(),
  sidePanel: onScreenSidePanelSchema.optional(),
});

export type OnScreen = z.infer<typeof onScreenSchema>;
export type OnScreenViewing = z.infer<typeof onScreenViewingSchema>;
export type OnScreenSidePanel = z.infer<typeof onScreenSidePanelSchema>;

/**
 * The tool the agent calls to read the page beside the side panel (#793 PR 2).
 * Its body pauses the turn with LangGraph `interrupt()` while the extension
 * reads the page -- the same mechanism `askUser` uses (`askUserAgentTool` in
 * `packages/agent-tool-registry/src/registry.ts`, and
 * `docs/architecture/proactive-ask-user.md`) -- so it never does anything with
 * a side effect before the interrupt, and resumes with a `captureId` rather
 * than the page's own text, so raw page content never rides through a run's
 * checkpoint or request log.
 */
export const READ_CURRENT_PAGE_TOOL_NAME = "read_current_page";

/**
 * Marks the tool's own return value (`formatPageResult` in
 * `@sourceweft/on-screen-context`). Distinct from, though spelled the same as,
 * the smaller shape the backend's output-normalizer derives from it for the
 * stored message record (Task 6) -- that shape never carries page text.
 */
export const CURRENT_PAGE_RESULT_TYPE = "current_page_result";

/** Finish reason a turn ends with when it parked on a page-read request. */
export const CURRENT_PAGE_FINISH_REASON = "current_page_requested";

/**
 * What `read_current_page` can ask for in this PR (#793 PR 2). `pdf` and
 * `youtube` join `PAGE_READ_KINDS` in later PRs (3, 4) -- `want` here is never
 * wider than what the tool actually supports yet.
 */
export const CURRENT_PAGE_WANT_KINDS = ["text", "screenshot", "tabs"] as const;
export type CurrentPageWant = (typeof CURRENT_PAGE_WANT_KINDS)[number];

/**
 * The value `interrupt()` pauses the turn with, and what rides the SSE
 * tool-output channel as a sibling of `tool_confirmation_request` and
 * `user_question_request` (`toolConfirmationRequestSchema`,
 * `agentQuestionRequestSchema`). Deliberately carries no url or title: neither
 * the model nor this request's own producer passes the page's address or
 * title to get here -- only how it wants to read whatever is actually open in
 * the panel, and why.
 */
export const currentPageRequestSchema = z.strictObject({
  type: z.literal("current_page_request"),
  schemaVersion: z.literal(1),
  /** Stable, payload-derived id used to route the resume back on reply. */
  id: z.string().min(1),
  /** Originating tool-call id of the read_current_page call. */
  toolCallId: z.string().min(1),
  /**
   * LangGraph interrupt id, when the runtime exposed one -- same role as on
   * `agentQuestionRequestSchema.interruptId`.
   */
  interruptId: z.string().min(1).optional(),
  want: z.enum(CURRENT_PAGE_WANT_KINDS),
  reason: z.string().trim().min(1).max(200),
});
export type CurrentPageRequest = z.infer<typeof currentPageRequestSchema>;

/**
 * Status codes a page read can resume with (plan Global Constraints). Only
 * `ok` carries a `captureId` -- every other status is a reason the model
 * receives instead of content, and none of them may smuggle one in.
 */
export const PAGE_READ_STATUSES = [
  "ok",
  "declined",
  "blocked",
  "unsupported",
  "no_text",
  "page_changed",
  "page_not_visible",
  "too_large",
  "failed",
] as const;
export type PageReadStatus = (typeof PAGE_READ_STATUSES)[number];

/**
 * `PAGE_READ_STATUSES` minus `"ok"` -- the status codes a failed resume, a
 * failed `page-read-result` extension message, or `formatPageFailure` may
 * carry. Derived once, here, from `PAGE_READ_STATUSES` itself (rather than
 * spelled out again) so nothing downstream keeps its own copy of the list.
 */
export const PAGE_READ_FAILURE_STATUSES = PAGE_READ_STATUSES.filter(
  (status): status is Exclude<PageReadStatus, "ok"> => status !== "ok",
);

/**
 * The resume payload for a `current_page_request` interrupt. Only the `"ok"`
 * branch may carry a `captureId` -- every other status is `strictObject`, so a
 * failed resume cannot smuggle one in.
 */
export const currentPageResumeSchema = z.union([
  z.strictObject({
    status: z.literal("ok"),
    captureId: z.string().min(1),
    interruptId: z.string().min(1).optional(),
  }),
  z.strictObject({
    status: z.enum(PAGE_READ_FAILURE_STATUSES),
    interruptId: z.string().min(1).optional(),
  }),
]);
export type CurrentPageResume = z.infer<typeof currentPageResumeSchema>;
