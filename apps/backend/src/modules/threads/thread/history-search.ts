import type { PoolClient } from "pg";
import { database } from "@sourceweft/db";
import { escapeLikePattern, escapeTagText } from "../../../shared/strings";
import { stripCitationMarkers } from "../agent/turn/citations";
import { collapseSupersededMessages } from "../turn/superseded-messages";
import { buildSearchSnippet } from "./search-snippet";

/**
 * The read layer behind the `chat_search` / `chat_read` agent tools: searching
 * and reading the CALLING user's own earlier chats. The text returned comes
 * from other private conversations of the same person, so the scope here is the
 * single thing standing between the model and another user's data. Both
 * functions scope to, and only to:
 *
 *   - `threads.created_by = userId`  (the caller owns the chat),
 *   - the same `teamId` + `workspaceId` (taken from the server-side turn,
 *     never from tool input),
 *   - `origin = 'user'`             (not a sub-agent, scheduled or assistant
 *                                     conversation),
 *   - `parent_thread_id is null`    (a top-level chat, not a nested run),
 *   - `id <> excludeThreadId`       (never the current chat; the model already
 *                                     has it).
 *
 * Deliberately NOT the shared `threadVisibilityClause`: that clause also admits
 * other members' workspace- and public-visible chats, which must never surface
 * here. Archived chats ARE in scope. A chat with its own memory switched off
 * can still be FOUND by another chat's search (that is an extraction concern,
 * not a read one); it simply is not offered the tools on its own turns.
 */

export const CHAT_SEARCH_MAX_TERMS = 8;
export const CHAT_SEARCH_MAX_RESULTS = 10;
export const CHAT_READ_PAGE_MAX_MESSAGES = 20;
export const CHAT_READ_PAGE_MAX_CHARS = 12_000;
/** Ceiling on each query so a pathological scan cannot pin a connection. */
const CHAT_HISTORY_STATEMENT_TIMEOUT_MS = 5_000;

/** PostgreSQL text cannot hold a NUL byte; strip it rather than error on it. */
// eslint-disable-next-line no-control-regex -- matching the NUL byte is the point
const NULL_BYTE = new RegExp("\\u0000", "g");

export type ChatSearchResultRow = {
  threadId: string;
  title: string;
  lastMessageAt: string | null;
  snippet: string;
  matchedTerms: number;
};

export type ChatReadMessageRow = {
  role: "user" | "assistant";
  /** Already stripped of citation markers and escaped as untrusted data. */
  content: string;
  createdAt: string;
  /** True when the message was cut to the page character cap. */
  truncated?: boolean;
};

export type ReadOwnThreadResult =
  | {
      ok: true;
      title: string;
      messages: ChatReadMessageRow[];
      nextCursor: string | null;
    }
  | { ok: false; reason: "not_found" | "invalid_cursor" };

/**
 * Split a query into at most {@link CHAT_SEARCH_MAX_TERMS} distinct terms on
 * whitespace, punctuation and symbols. A run of CJK with no spaces is one term
 * (CJK are letters, not punctuation), which is why the tool asks the model to
 * separate keywords — CJK included — with spaces. NUL bytes are dropped first
 * (PostgreSQL text cannot carry them). Case folds for de-duplication only; the
 * original casing is kept because ILIKE is case-insensitive anyway.
 */
export function splitSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.replace(NULL_BYTE, "").split(/[\s\p{P}\p{S}]+/u)) {
    const term = raw.trim();
    if (term.length < 1) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= CHAT_SEARCH_MAX_TERMS) break;
  }
  return terms;
}

type ReadCursor = { createdAt: string; id: string };

/** Opaque, position-only continuation: the (createdAt, id) of the last row sent. */
export function encodeReadCursor(cursor: ReadCursor): string {
  return Buffer.from(
    JSON.stringify({ c: cursor.createdAt, i: cursor.id }),
  ).toString("base64url");
}

/**
 * Decode a cursor, returning null for anything malformed (never throws). The
 * shape is validated, not just the field types: `c` must be a parseable
 * timestamp within a sane length and `i` a non-empty id of sane length, so junk
 * that happens to be valid JSON (e.g. `{c:"zzz",i:"x"}`) is rejected rather than
 * paginating from a nonsense position.
 */
export function decodeReadCursor(token: string): ReadCursor | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(token, "base64url").toString("utf8"),
    );
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const { c, i } = record;
    if (typeof c !== "string" || typeof i !== "string") return null;
    if (c.length === 0 || c.length > 64 || Number.isNaN(Date.parse(c))) {
      return null;
    }
    if (i.length === 0 || i.length > 256) return null;
    return { createdAt: c, id: i };
  } catch {
    return null;
  }
}

/**
 * Order two messages by (createdAt, id) using plain code-unit string
 * comparison. The read path sorts and paginates in JS with THIS one comparison,
 * rather than trusting the database's `order by id`, because the id column's
 * collation (C vs a locale collation) could order ids differently from the
 * cursor check and open a pagination gap. createdAt is an ISO-8601 UTC string,
 * so its lexical order is its chronological order.
 */
function compareByPosition(
  a: { createdAt: string; id: string },
  b: { createdAt: string; id: string },
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/** True when a message sorts strictly after the cursor by (createdAt, id). */
function isAfterCursor(
  message: { createdAt: string; id: string },
  cursor: ReadCursor,
): boolean {
  return compareByPosition(message, cursor) > 0;
}

/**
 * Strip C0 control characters other than tab and newline (and DEL). A control
 * character survives `escapeTagText` unchanged, but `JSON.stringify` later
 * expands each to a six-character `\u00XX` escape — so a page measured at the
 * 12,000-char cap could serialize to ~72k, blowing past the model's offload
 * threshold and (before the anchored-prefix detector) the redaction cap. After
 * stripping, the only escapes left are `"`, `\\`, `\n`, `\t` (each 2×), bounding
 * the serialized page to ~2× its measured length.
 */
// eslint-disable-next-line no-control-regex -- stripping C0 controls is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

export function stripControlCharacters(text: string): string {
  return text.replace(CONTROL_CHARS, "");
}

/**
 * Cut escaped text to at most `max` UTF-16 code units without leaving behind a
 * split surrogate pair or half an HTML entity — either of which PostgreSQL's
 * jsonb would reject. Exported for unit testing the surrogate-boundary case.
 */
export function truncateEscaped(escaped: string, max: number): string {
  if (escaped.length <= max) return escaped;
  let cut = escaped.slice(0, max);
  // Slicing may land between a surrogate pair; a lone leading (high) surrogate
  // is not a valid code point, so drop it. This also makes the cut code-point
  // safe — it can only ever end on a whole character.
  const lastUnit = cut.charCodeAt(cut.length - 1);
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) cut = cut.slice(0, -1);
  // Drop a dangling partial entity like "&am" so we never emit broken markup.
  return cut.replace(/&[^;]*$/, "");
}

/**
 * Run `fn` inside a transaction that caps every statement at
 * {@link CHAT_HISTORY_STATEMENT_TIMEOUT_MS}, so a runaway scan over one user's
 * many chats is cancelled rather than holding a pooled connection. Mirrors the
 * `set local statement_timeout` pattern in artifact-records/repository.ts, but
 * on the raw pool because these queries are hand-written SQL.
 */
async function withStatementTimeout<T>(
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await database.connect();
  let released = false;
  try {
    await client.query("begin");
    await client.query(
      `set local statement_timeout = ${Math.trunc(CHAT_HISTORY_STATEMENT_TIMEOUT_MS)}`,
    );
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    // If the rollback itself fails the connection is likely broken, so hand the
    // error to release() and the pool discards the client instead of reusing a
    // bad one; a clean rollback means the client is fine to return to the pool.
    let rollbackFailed = false;
    try {
      await client.query("rollback");
    } catch {
      rollbackFailed = true;
    }
    client.release(rollbackFailed ? (error as Error) : undefined);
    released = true;
    throw error;
  } finally {
    if (!released) client.release();
  }
}

/**
 * A message's content with canonical `[citation:…]` markers removed, so neither
 * search matching nor the snippet counts marker text as content. Stored
 * assistant markers are normalized to this canonical ASCII form upstream
 * (see `normalizeAssistantCitations`); rare raw variants are tidied in JS by
 * `stripCitationMarkers` when the snippet is built.
 */
const LIVE_CONTENT_SQL =
  "regexp_replace(m.content, '\\[citation:[^]]*\\]', '', 'g')";

/**
 * A term matches a message when it is in the marker-free content. The cheap raw
 * `m.content ilike` is tested first so the planner runs the `regexp_replace`
 * only on rows that already match on raw content — a multi-term query over a
 * large history cannot make every row pay for the rewrite. A term that appears
 * only inside a marker passes the raw test but fails the stripped one, so it is
 * correctly not counted.
 */
function termContentMatchSql(patternParam: string): string {
  return `(m.content ilike ${patternParam} escape '\\' and ${LIVE_CONTENT_SQL} ilike ${patternParam} escape '\\')`;
}

/**
 * The SQL that picks one non-superseded user/assistant message of a thread,
 * never a tool row, an error turn or an empty placeholder, matching on the
 * marker-free content. `tableAlias` is the thread the fragment is correlated
 * with; `patternParam` is the `$n` of the ILIKE pattern. Built once so the
 * per-term rank and the snippet lateral stay in exact step.
 */
function liveMessageMatchSql(tableAlias: string, patternParam: string): string {
  return `exists (
    select 1 from messages m
    where m.thread_id = ${tableAlias}.id
      and m.role in ('user', 'assistant')
      and coalesce(m.metadata ->> 'isError', '') <> 'true'
      and length(btrim(m.content)) > 0
      and not exists (
        select 1 from messages c where c.parent_message_id = m.id
      )
      and ${termContentMatchSql(patternParam)}
  )`;
}

/**
 * The caller's own chats whose title or live user/assistant text matches the
 * query, ranked by how many distinct terms each matched, then by most recent
 * activity. Returns at most {@link CHAT_SEARCH_MAX_RESULTS}. An empty query (no
 * usable terms) matches nothing.
 */
export async function searchOwnThreads(input: {
  teamId: string;
  workspaceId: string;
  userId: string;
  excludeThreadId: string;
  query: string;
  limit?: number;
}): Promise<ChatSearchResultRow[]> {
  const terms = splitSearchTerms(input.query);
  if (terms.length === 0) return [];
  // Clamp into [1, max] so a non-positive limit can never become `limit 0` or a
  // negative SQL limit, and nothing can ask for more than the cap.
  const limit = Math.min(
    Math.max(1, Math.trunc(input.limit ?? CHAT_SEARCH_MAX_RESULTS)),
    CHAT_SEARCH_MAX_RESULTS,
  );

  // $1 team, $2 workspace, $3 user, $4 excluded thread, $5.. term patterns,
  // last the limit.
  const params: unknown[] = [
    input.teamId,
    input.workspaceId,
    input.userId,
    input.excludeThreadId,
  ];
  const patternParam = terms.map((term) => {
    params.push(`%${escapeLikePattern(term)}%`);
    return `$${params.length}`;
  });
  params.push(limit);
  const limitParam = `$${params.length}`;

  // One (title OR live-message) test per term: the rank is how many pass.
  const rankSql = patternParam
    .map(
      (param) =>
        `(case when (t.title ilike ${param} escape '\\' or ${liveMessageMatchSql("t", param)}) then 1 else 0 end)`,
    )
    .join(" + ");
  const titleMatchSql = patternParam
    .map((param) => `t.title ilike ${param} escape '\\'`)
    .join(" or ");
  const anyTermSql = patternParam
    .map((param) => termContentMatchSql(param))
    .join(" or ");

  const result = await withStatementTimeout((client) =>
    client.query<{
      id: string;
      title: string;
      last_message_at: Date | string | null;
      matched_terms: number;
      hit_content: string | null;
    }>(
      `
      select
        t.id,
        t.title,
        t.last_message_at,
        (${rankSql}) as matched_terms,
        hit.content as hit_content
      from threads t
      left join lateral (
        select ${LIVE_CONTENT_SQL} as content
        from messages m
        where m.thread_id = t.id
          and m.role in ('user', 'assistant')
          and coalesce(m.metadata ->> 'isError', '') <> 'true'
          and length(btrim(m.content)) > 0
          and not exists (
            select 1 from messages c where c.parent_message_id = m.id
          )
          and (${anyTermSql})
        order by m.created_at desc, m.id desc
        limit 1
      ) hit on true
      where t.team_id = $1
        and t.workspace_id = $2
        and t.created_by = $3
        and t.origin = 'user'
        and t.parent_thread_id is null
        and t.id <> $4
        and (hit.content is not null or (${titleMatchSql}))
      order by matched_terms desc,
               coalesce(t.last_message_at, t.created_at) desc,
               t.id desc
      limit ${limitParam}
    `,
      params,
    ),
  );

  return result.rows.map((row) => {
    const source = stripControlCharacters(
      stripCitationMarkers(row.hit_content ?? row.title),
    );
    const focus = terms.find((term) =>
      source.toLowerCase().includes(term.toLowerCase()),
    );
    return {
      threadId: row.id,
      title: row.title,
      lastMessageAt: row.last_message_at
        ? new Date(row.last_message_at).toISOString()
        : null,
      snippet: buildSearchSnippet(source, focus ?? terms[0]!),
      matchedTerms: Number(row.matched_terms),
    };
  });
}

/**
 * One page of a chat the caller owns: its user and assistant text only, oldest
 * first, with superseded (edited / regenerated) versions collapsed away and
 * error and empty turns dropped, citation markers stripped. A thread outside
 * the ownership scope — another user's, another workspace's, a sub-agent /
 * scheduled / assistant chat, or the current chat — is reported as `not_found`
 * exactly like a missing id, so the tool never reveals that it exists. A
 * malformed cursor is `invalid_cursor`; neither case throws.
 *
 * Marker stripping and escaping run only on the messages that land on the page
 * (both are linear, but the thread may be long and its messages unbounded). A
 * message that strips to nothing — only citation markers — is dropped; a single
 * message larger than the character cap is truncated (measured on the escaped
 * text) with `truncated: true`, not allowed to bypass the cap.
 */
export async function readOwnThread(input: {
  teamId: string;
  workspaceId: string;
  userId: string;
  threadId: string;
  excludeThreadId: string;
  cursor?: string | null;
}): Promise<ReadOwnThreadResult> {
  let cursor: ReadCursor | null = null;
  if (input.cursor) {
    cursor = decodeReadCursor(input.cursor);
    if (!cursor) return { ok: false, reason: "invalid_cursor" };
  }
  // A NUL byte can never be a real thread id; strip it so the lookup simply
  // misses (not_found) instead of erroring in the driver.
  const threadId = input.threadId.replace(NULL_BYTE, "");

  const loaded = await withStatementTimeout(async (client) => {
    const scope = await client.query<{ title: string }>(
      `
      select title from threads
      where id = $1
        and team_id = $2
        and workspace_id = $3
        and created_by = $4
        and origin = 'user'
        and parent_thread_id is null
        and id <> $5
      limit 1
    `,
      [
        threadId,
        input.teamId,
        input.workspaceId,
        input.userId,
        input.excludeThreadId,
      ],
    );
    const scopeRow = scope.rows[0];
    if (!scopeRow) return { title: null as string | null, rows: [] };

    // The WHOLE thread, every role, so superseding is resolved before any
    // filter: when a regeneration produced an error turn, the error version
    // supersedes the good one and both drop — never leaving the stale earlier
    // version behind. Content is only selected for user/assistant rows, and the
    // error flag is read without loading the whole metadata blob.
    const rows = await client.query<{
      id: string;
      parent_message_id: string | null;
      role: "user" | "assistant" | "system" | "tool";
      content: string;
      is_error: boolean;
      created_at: Date | string;
    }>(
      `
      select
        id,
        parent_message_id,
        role,
        (case when role in ('user', 'assistant') then content else '' end) as content,
        (coalesce(metadata ->> 'isError', '') = 'true') as is_error,
        created_at
      from messages
      where thread_id = $1 and team_id = $2 and workspace_id = $3
      order by created_at asc, id asc
    `,
      [threadId, input.teamId, input.workspaceId],
    );
    return { title: scopeRow.title, rows: rows.rows };
  });

  if (loaded.title === null) return { ok: false, reason: "not_found" };

  const live = collapseSupersededMessages(
    loaded.rows.map((row) => ({
      id: row.id,
      parentMessageId: row.parent_message_id,
      role: row.role,
      content: row.content,
      isError: row.is_error === true,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  )
    .filter(
      (row) =>
        (row.role === "user" || row.role === "assistant") &&
        !row.isError &&
        row.content.trim().length > 0,
    )
    .map((row) => ({
      role: row.role as "user" | "assistant",
      rawContent: row.content,
      createdAt: row.createdAt,
      id: row.id,
    }))
    .sort(compareByPosition);

  const after = cursor
    ? live.filter((row) => isAfterCursor(row, cursor))
    : live;

  const page: ChatReadMessageRow[] = [];
  let chars = 0;
  // Index in `after` of the last message consumed (included OR dropped). The
  // cursor is this message's position; anything beyond it is the next page.
  let processed = -1;
  for (let i = 0; i < after.length; i += 1) {
    if (page.length >= CHAT_READ_PAGE_MAX_MESSAGES) break;
    const row = after[i]!;
    // Strip + escape only on-page candidates; both are linear. Control chars are
    // removed first so the page cap, measured here, also bounds the serialized
    // size (a control char escapes to six chars in JSON, inflating the page 6×).
    const escaped = escapeTagText(
      stripControlCharacters(stripCitationMarkers(row.rawContent)),
    );
    // A whole message that would overflow a non-empty page waits for next page.
    if (page.length > 0 && chars + escaped.length > CHAT_READ_PAGE_MAX_CHARS) {
      break;
    }
    processed = i;
    if (escaped.trim().length === 0) continue; // only markers / whitespace: drop
    if (chars + escaped.length > CHAT_READ_PAGE_MAX_CHARS) {
      // Lone oversized message: truncate to the cap rather than bypass it.
      const content = truncateEscaped(escaped, CHAT_READ_PAGE_MAX_CHARS);
      page.push({
        role: row.role,
        content,
        createdAt: row.createdAt,
        truncated: true,
      });
      break;
    }
    page.push({ role: row.role, content: escaped, createdAt: row.createdAt });
    chars += escaped.length;
  }

  const more = processed >= 0 && processed < after.length - 1;
  const nextCursor = more
    ? encodeReadCursor({
        createdAt: after[processed]!.createdAt,
        id: after[processed]!.id,
      })
    : null;

  return { ok: true, title: loaded.title, messages: page, nextCursor };
}
