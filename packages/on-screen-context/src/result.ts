import {
  CURRENT_PAGE_RESULT_TYPE,
  type CurrentPageWant,
  type PageReadStatus,
} from "@sourceweft/contracts/on-screen";
import { CHAT_WEB_PAGE_MAX_TOTAL_CHARS } from "@sourceweft/contracts/stream";

/** One page's content as read back from the extension, before the per-turn
 * character budget is applied. */
export type PageResultPage = {
  url: string;
  title: string;
  text: string;
  kind: string;
  truncated: boolean;
};

/**
 * Escaping convention copied from `formatWebFetchResults`
 * (`packages/builtin-tool-web-search/src/format.ts`), which wraps attached web
 * pages in the same kind of element for the same reason: the page's own text,
 * title and url are all untrusted, so a literal `<` or `>` inside them must
 * never be read as markup by the model.
 */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Spends the shared `CHAT_WEB_PAGE_MAX_TOTAL_CHARS` budget across however many
 * pages were read, in the order given -- the same sequential-allocation rule
 * the plan uses once several tabs can be read at once (PR 5). A page that did
 * not fully fit, or that the extension already marked truncated, comes back
 * with `truncated: true`.
 */
function allocateCharBudget(
  pages: readonly PageResultPage[],
  totalBudget: number,
): PageResultPage[] {
  let remaining = totalBudget;
  return pages.map((page) => {
    const allowed = Math.max(0, Math.min(remaining, page.text.length));
    const truncated = page.truncated || allowed < page.text.length;
    remaining -= allowed;
    return { ...page, text: page.text.slice(0, allowed), truncated };
  });
}

/**
 * Builds `read_current_page`'s own return value: JSON text starting with
 * `{"type":"current_page_result"`, so the backend's output-normalizer (Task 6)
 * can read it back structurally without re-parsing prose.
 *
 * Each page's text still rides inside a `<current_page>` element, escaped the
 * same way `<web_page>` is escaped. That element is what protects the model's
 * reading of this text, not the JSON: JSON's own escaping only keeps the
 * `text` field a valid JSON string, it does not stop a literal
 * `</current_page>` inside the page's own text from appearing to close the
 * element early once the model reads the content as text. Escaping `<` and `>`
 * in the page's text, title and url before they go anywhere near the tag is
 * what actually prevents that, and is why a literal `</current_page>` in page
 * text must come back as `&lt;/current_page&gt;` here.
 */
export function formatPageResult(pages: readonly PageResultPage[]): string {
  const budgeted = allocateCharBudget(pages, CHAT_WEB_PAGE_MAX_TOTAL_CHARS);
  const resultPages = budgeted.map((page) => ({
    url: page.url,
    title: page.title,
    kind: page.kind,
    truncated: page.truncated,
    text: `<current_page url='${escapeAttribute(page.url)}' title='${escapeAttribute(page.title)}' kind='${escapeAttribute(page.kind)}' truncated='${page.truncated}'>${escapeText(page.text)}</current_page>`,
  }));
  return JSON.stringify({
    type: CURRENT_PAGE_RESULT_TYPE,
    truncated: resultPages.some((page) => page.truncated),
    pages: resultPages,
  });
}

/**
 * One short, status-specific sentence -- never a retry, and never another
 * method: the model decides what, if anything, to do next, rather than this
 * function nudging it toward one path automatically.
 */
const FAILURE_SUGGESTIONS: Record<Exclude<PageReadStatus, "ok">, string> = {
  declined: "The user declined to share this page.",
  blocked: "This site is on the block list and cannot be read.",
  unsupported: "This kind of page cannot be read with this tool.",
  no_text: "The page has no readable text.",
  page_changed: "The page changed before it could be read.",
  page_not_visible: "The tab was not visible when the read was attempted.",
  too_large: "The page is larger than the read limit.",
  failed: "The page could not be read.",
};

export function formatPageFailure(
  status: Exclude<PageReadStatus, "ok">,
): string {
  return `read_current_page: ${status}. ${FAILURE_SUGGESTIONS[status]}`;
}

/** Per-turn successful-read limits (plan Global Constraints). */
const PER_TURN_READ_LIMITS: Record<CurrentPageWant, number> = {
  text: 1,
  screenshot: 2,
  tabs: 1,
};

/** How many more reads of this kind this turn allows, given how many already
 * succeeded. Never negative. */
export function remainingReads(want: CurrentPageWant, used: number): number {
  return Math.max(0, PER_TURN_READ_LIMITS[want] - used);
}
