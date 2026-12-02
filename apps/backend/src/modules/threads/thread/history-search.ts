import { database } from "@sourceweft/db";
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

export type ChatSearchResultRow = {
  threadId: string;
  title: string;
  lastMessageAt: string | null;
  snippet: string;
  matchedTerms: number;
};

export type ChatReadMessageRow = {
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};

export type ReadOwnThreadResult =
  | {
      ok: true;
      title: string;
      messages: ChatReadMessageRow[];
      nextCursor: string | null;
    }
  | { ok: false; reason: "not_found" | "invalid_cursor" };

/** Escapes `\`, `%` and `_` so a search term matches them literally in ILIKE. */
function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Split a query into at most {@link CHAT_SEARCH_MAX_TERMS} distinct terms on
 * whitespace, punctuation and symbols. A run of CJK with no spaces is one term
 * (CJK are letters, not punctuation), which is why the tool asks the model to
 * separate keywords — CJK included — with spaces. Case folds for de-duplication
 * only; the original casing is kept because ILIKE is case-insensitive anyway.
 */
export function splitSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.split(/[\s\p{P}\p{S}]+/u)) {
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

/** Decode a cursor, returning null for anything malformed (never throws). */
export function decodeReadCursor(token: string): ReadCursor | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(token, "base64url").toString("utf8"),
    );
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.c !== "string" || typeof record.i !== "string") {
      return null;
    }
    return { createdAt: record.c, id: record.i };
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
 * The SQL that picks one non-superseded user/assistant message of a thread,
 * never a tool row, an error turn or an empty placeholder. `tableAlias` is the
 * thread the fragment is correlated with; `patternParam` is the `$n` of the
 * ILIKE pattern. Built once so the per-term rank and the snippet lateral stay
 * in exact step.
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
      and m.content ilike ${patternParam} escape '\\'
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
  const limit = Math.min(
    input.limit ?? CHAT_SEARCH_MAX_RESULTS,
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
    .map((param) => `m.content ilike ${param} escape '\\'`)
    .join(" or ");

  const result = await database.query<{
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
        select m.content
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
  );

  return result.rows.map((row) => {
    const source = stripCitationMarkers(row.hit_content ?? row.title);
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

  const scope = await database.query<{ title: string }>(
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
      input.threadId,
      input.teamId,
      input.workspaceId,
      input.userId,
      input.excludeThreadId,
    ],
  );
  const scopeRow = scope.rows[0];
  if (!scopeRow) return { ok: false, reason: "not_found" };

  // The WHOLE thread, every role, so superseding is resolved before any filter:
  // when a regeneration produced an error turn, the error version supersedes the
  // good one and both drop — never leaving the stale earlier version behind.
  const loaded = await database.query<{
    id: string;
    parent_message_id: string | null;
    role: "user" | "assistant" | "system" | "tool";
    content: string;
    metadata: Record<string, unknown> | null;
    created_at: Date | string;
  }>(
    `
      select id, parent_message_id, role, content, metadata, created_at
      from messages
      where thread_id = $1 and team_id = $2 and workspace_id = $3
      order by created_at asc, id asc
    `,
    [input.threadId, input.teamId, input.workspaceId],
  );

  const live = collapseSupersededMessages(
    loaded.rows.map((row) => ({
      id: row.id,
      parentMessageId: row.parent_message_id,
      role: row.role,
      content: row.content,
      isError:
        (row.metadata as Record<string, unknown> | null)?.isError === true,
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
      content: stripCitationMarkers(row.content),
      createdAt: row.createdAt,
      id: row.id,
    }))
    // Re-sort in JS so the page order is exactly the cursor's comparison, not
    // the database's id collation (see compareByPosition).
    .sort(compareByPosition);

  const after = cursor
    ? live.filter((row) => isAfterCursor(row, cursor))
    : live;

  const page: Array<ChatReadMessageRow & { id: string }> = [];
  let chars = 0;
  for (const row of after) {
    if (
      page.length > 0 &&
      (page.length >= CHAT_READ_PAGE_MAX_MESSAGES ||
        chars + row.content.length > CHAT_READ_PAGE_MAX_CHARS)
    ) {
      break;
    }
    page.push({
      role: row.role,
      content: row.content,
      createdAt: row.createdAt,
      id: row.id,
    });
    chars += row.content.length;
  }

  const last = page.at(-1);
  const more = last ? after.length > page.length : false;
  const nextCursor =
    last && more
      ? encodeReadCursor({ createdAt: last.createdAt, id: last.id })
      : null;

  return {
    ok: true,
    title: scopeRow.title,
    messages: page.map((row) => ({
      role: row.role,
      content: row.content,
      createdAt: row.createdAt,
    })),
    nextCursor,
  };
}
