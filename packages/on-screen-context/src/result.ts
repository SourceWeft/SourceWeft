import {
  CURRENT_PAGE_RESULT_TYPE,
  PAGE_READ_FAILURE_STATUSES,
  type CurrentPageWant,
  type PageReadStatus,
} from "@sourceweft/contracts/on-screen";
import { CHAT_WEB_PAGE_MAX_TOTAL_CHARS } from "@sourceweft/contracts/stream";
import { redactUrlQuery } from "@sourceweft/contracts";

/**
 * One page's content as read back from the extension, before the per-turn
 * character budget is applied. `kind` matches `captureMessageSchema`'s own
 * two text kinds (`page`/`selection`, in `packages/contracts/src/extension-capture.ts`).
 */
export type PageResultPage = {
  url: string;
  title: string;
  text: string;
  kind: "page" | "selection";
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

type BudgetedPage = {
  kind: PageResultPage["kind"];
  truncated: boolean;
  /** Escaped attribute values -- never written anywhere else unescaped. */
  url: string;
  title: string;
  /** Already escaped and already budgeted: the exact text that goes inside
   * the `<current_page>` element, nothing more done to it after this. */
  escapedText: string;
};

/**
 * Escapes each page's text first, then spends the shared
 * `CHAT_WEB_PAGE_MAX_TOTAL_CHARS` budget across however many pages were read,
 * in the order given -- the same sequential-allocation rule the plan uses once
 * several tabs can be read at once (PR 5).
 *
 * The budget is spent on the *escaped* length, not the raw one: escaping can
 * grow a character (`<` becomes `&lt;`, four characters), and the limit is
 * about what the model actually receives, not what the page originally
 * contained. A page that did not fully fit after escaping, or that the
 * extension already marked truncated, comes back with `truncated: true`.
 */
function allocateEscapedCharBudget(
  pages: readonly PageResultPage[],
  totalBudget: number,
): BudgetedPage[] {
  let remaining = totalBudget;
  return pages.map((page) => {
    const escaped = escapeText(page.text);
    const allowed = Math.max(0, Math.min(remaining, escaped.length));
    const truncated = page.truncated || allowed < escaped.length;
    remaining -= allowed;
    return {
      kind: page.kind,
      truncated,
      url: escapeAttribute(page.url),
      title: escapeAttribute(page.title),
      escapedText: escaped.slice(0, allowed),
    };
  });
}

/**
 * Builds `read_current_page`'s own return value: JSON text starting with
 * `{"type":"current_page_result"`, so the backend's output-normalizer (Task 6)
 * can read it back structurally without re-parsing prose.
 *
 * Each page's text rides inside a `<current_page>` element, escaped the same
 * way `<web_page>` is escaped. That element is what protects the model's
 * reading of this text, not the JSON: JSON's own escaping only keeps the
 * `text` field a valid JSON string, it does not stop a literal
 * `</current_page>` inside the page's own text, title or url from appearing to
 * close the element early (or open a fake one) once the model reads the
 * content as text. Escaping `<` and `>` in all three before they go anywhere
 * near the tag is what actually prevents that.
 *
 * The url and title are carried *only* as the element's escaped attributes --
 * deliberately not duplicated anywhere else in the JSON. A plain
 * `pages[].url`/`pages[].title` field would sit outside the escaped element
 * and reach the model's reading of this text completely unescaped (JSON does
 * not escape `<`/`>`), which is exactly the forgery this function exists to
 * rule out.
 */
export function formatPageResult(pages: readonly PageResultPage[]): string {
  const budgeted = allocateEscapedCharBudget(
    pages,
    CHAT_WEB_PAGE_MAX_TOTAL_CHARS,
  );
  const resultPages = budgeted.map((page) => ({
    kind: page.kind,
    truncated: page.truncated,
    text: `<current_page url='${page.url}' title='${page.title}' kind='${escapeAttribute(page.kind)}' truncated='${page.truncated}'>${page.escapedText}</current_page>`,
  }));
  return JSON.stringify({
    type: CURRENT_PAGE_RESULT_TYPE,
    truncated: resultPages.some((page) => page.truncated),
    pages: resultPages,
  });
}

type PageReadFailureStatus = (typeof PAGE_READ_FAILURE_STATUSES)[number];

/**
 * One short, status-specific sentence -- never a retry, and never another
 * method: the model decides what, if anything, to do next, rather than this
 * function nudging it toward one path automatically.
 *
 * Keyed by `PAGE_READ_FAILURE_STATUSES` (imported, not re-spelled): `satisfies`
 * still forces this object to have exactly those keys, so adding or removing a
 * status in `packages/contracts/src/on-screen.ts` fails this file's build
 * until a sentence is added or removed here too.
 */
const FAILURE_SUGGESTIONS = {
  declined: "The user declined to share this page.",
  blocked: "This site is on the block list and cannot be read.",
  unsupported: "This kind of page cannot be read with this tool.",
  no_text: "The page has no readable text.",
  page_changed: "The page changed before it could be read.",
  page_not_visible: "The tab was not visible when the read was attempted.",
  too_large: "The page is larger than the read limit.",
  failed: "The page could not be read.",
} satisfies Record<PageReadFailureStatus, string>;

export function formatPageFailure(status: PageReadFailureStatus): string {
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

/**
 * What the model gets for a read beyond the per-turn limit. Not a status
 * code: nothing was attempted, the page was simply read already this turn.
 */
export function formatReadLimitReached(want: CurrentPageWant): string {
  return `read_current_page: already read. The page's ${want} was already read in this turn; use that result.`;
}

/** The record of a read kept with the conversation: never the page text. */
export type PageReadSummary = {
  type: typeof CURRENT_PAGE_RESULT_TYPE;
  status: PageReadStatus;
  /** Set when the read was refused because this turn already had one. */
  alreadyRead?: true;
  pages: Array<{ title: string; url: string; chars: number }>;
};

function decodeAttribute(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const FAILURE_PREFIX = /^read_current_page: ([a-z_]+|already read)\./;
const OPENING_TAG = /^<current_page url='([^']*)' title='([^']*)'[^>]*>/;
const CLOSING_TAG = "</current_page>";

/**
 * Reads a `read_current_page` result (`formatPageResult`, `formatPageFailure`
 * or `formatReadLimitReached`) back into what the conversation keeps: each
 * page's title, its url without query or fragment, and how many characters
 * the model received. Returns null for anything else.
 */
export function summarizePageReadOutput(text: string): PageReadSummary | null {
  const trimmed = text.trim();
  const failure = FAILURE_PREFIX.exec(trimmed);
  if (failure) {
    const status = failure[1];
    if (status === "already read") {
      return {
        type: CURRENT_PAGE_RESULT_TYPE,
        status: "failed",
        alreadyRead: true,
        pages: [],
      };
    }
    return (PAGE_READ_FAILURE_STATUSES as readonly string[]).includes(
      status ?? "",
    )
      ? {
          type: CURRENT_PAGE_RESULT_TYPE,
          status: status as PageReadStatus,
          pages: [],
        }
      : null;
  }
  if (!trimmed.startsWith(`{"type":"${CURRENT_PAGE_RESULT_TYPE}"`)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const pages = (parsed as { pages?: unknown }).pages;
  if (!Array.isArray(pages)) return null;
  return {
    type: CURRENT_PAGE_RESULT_TYPE,
    status: "ok",
    pages: pages.flatMap((page) => {
      const element = (page as { text?: unknown })?.text;
      if (typeof element !== "string") return [];
      const tag = OPENING_TAG.exec(element);
      if (!tag || !element.endsWith(CLOSING_TAG)) return [];
      return [
        {
          title: decodeAttribute(tag[2] ?? ""),
          url: redactUrlQuery(decodeAttribute(tag[1] ?? "")),
          chars: element.length - tag[0].length - CLOSING_TAG.length,
        },
      ];
    }),
  };
}
