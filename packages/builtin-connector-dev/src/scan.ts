import type {
  ConnectorDiscoveryPage,
  ConnectorItem,
} from "@sourceweft/contracts";
import type { DevClient } from "./client";
import { DevError } from "./errors";
import {
  MAX_ITEMS,
  MAX_REQUESTS,
  MAX_RETRIES,
  MAX_SCAN_RESTARTS,
  PER_PAGE,
  SCAN_TIMEOUT_MS,
} from "./limits";
import { toConnectorItem, type DevArticleListItem } from "./model";
import { resolveScope, type SelectionItem } from "./selection-scope";

/** The caps one scan enforces; each defaults to the matching package limit. */
export type ScanLimits = {
  /** Distinct articles one scan may read, across all selections. */
  MAX_ITEMS: number;
  /** HTTP requests the whole scan may make (the client's counter). */
  MAX_REQUESTS: number;
  /** Wall-clock budget of the whole scan. */
  SCAN_TIMEOUT_MS: number;
  /** Times a list restarts after its first page moves under it. */
  MAX_SCAN_RESTARTS: number;
};

const DEFAULTS: ScanLimits = {
  MAX_ITEMS,
  MAX_REQUESTS,
  SCAN_TIMEOUT_MS,
  MAX_SCAN_RESTARTS,
};

export type ScanDevInput = {
  /**
   * Public flavor: a client without a key. Account flavor: a keyed client.
   * The client must be fresh for this scan: the request budget reads the
   * client's lifetime request count, so a reused client starts the scan with
   * part of its budget already spent.
   */
  client: DevClient;
  flavor: "public" | "account";
  /**
   * The account flavor's own username (the one `users/me` was checked
   * against). The account's published articles are listed through the public
   * list for it, not `articles/me/published`: that route's items carry no
   * `edited_at`, so an edit of a never-edited article would never change the
   * scan hash. Required for the account flavor, ignored by the public one.
   */
  username?: string;
  /** The connector's selection (kind-qualified ids). */
  items: SelectionItem[];
  now?: () => number;
  limits?: Partial<ScanLimits>;
  signal?: AbortSignal;
};

/**
 * One discovery page plus the member-facing notices of the scan. The contract
 * has no field for notices, so they travel beside the page; the adapter logs
 * them and yields only the {@link ConnectorDiscoveryPage} part.
 */
export type DevScanPage = ConnectorDiscoveryPage & {
  items: ConnectorItem[];
  warnings: string[];
};

/** Shown when a cap or the deadline stopped the scan. */
export const SCAN_NARROW_WARNING =
  "The scan stopped before reading everything. Narrow your selection and sync again.";

/** Shown when a list kept changing while it was read. */
export const SCAN_UNSTABLE_WARNING =
  "DEV Community kept changing while it was read. Nothing was removed; it will be read again at the next sync.";

type IncompleteReason = "too_large" | "timeout" | "unstable";

/** Thrown inside a scan when it must give up without raising a platform error:
 * the run then yields an empty, non-reconciling page. */
class ScanIncomplete extends Error {
  constructor(readonly reason: IncompleteReason) {
    super(reason);
    this.name = "ScanIncomplete";
  }
}

/**
 * Scans the selected articles of dev.to and returns exactly one discovery
 * page.
 *
 * A scan that reads its whole scope cleanly is authoritative
 * (`reconcileMissing: true`): an article that is gone is simply absent and its
 * source is archived. A scan that hits a cap or the deadline, or whose lists
 * keep changing, returns an empty, non-reconciling page with a fixed warning,
 * so the run succeeds and archives nothing. It is `complete: true` like the
 * other connectors' incomplete scans: the orchestrator fails a run whose last
 * page is not complete. Every other failure (a 404 on a list route, a 5xx, a
 * malformed body, the offset-limit error, a hostile article url, a bad key)
 * propagates as a {@link DevError}; nothing is skipped and half-indexed.
 */
export async function scanDev(input: ScanDevInput): Promise<DevScanPage> {
  const now = input.now ?? Date.now;
  const limits: ScanLimits = { ...DEFAULTS, ...input.limits };
  const { client, flavor, signal } = input;
  const scope = resolveScope(input.items);
  if (flavor === "public" && input.items.length === 0) {
    // An empty selection cannot mean "everything on dev.to".
    throw new DevError("CONFIG_INVALID");
  }
  if (flavor === "account" && (scope.users.length || scope.orgs.length)) {
    // The account is the scope; only its own articles may be selected.
    throw new DevError("CONFIG_INVALID");
  }
  if (flavor === "account" && scope.articleIds.length === 0) {
    // Listing all of the account's articles needs its username.
    if (input.username === undefined) throw new DevError("CONFIG_INVALID");
  }
  const deadline = now() + limits.SCAN_TIMEOUT_MS;

  /** Checked before every client call so the caps bound the whole scan. One
   * call may send its request plus {@link MAX_RETRIES} retries, so that much
   * headroom is kept: the scan's request cap is never exceeded mid-call. */
  function budget(): void {
    if (signal?.aborted) throw new DevError("SITE_UNREACHABLE");
    if (now() >= deadline) throw new ScanIncomplete("timeout");
    if (client.requestCount() + MAX_RETRIES + 1 > limits.MAX_REQUESTS) {
      throw new ScanIncomplete("too_large");
    }
  }

  /** A client call under the budget. The client has its own hard ceiling on
   * requests, checked before it sends anything: a TOO_LARGE that arrives
   * without the request counter having moved is that ceiling (an oversized
   * response moves the counter first), and ends the scan incomplete instead of
   * failing it. */
  async function call<T>(fn: () => Promise<T>): Promise<T> {
    budget();
    const before = client.requestCount();
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof DevError &&
        error.code === "TOO_LARGE" &&
        client.requestCount() === before
      ) {
        throw new ScanIncomplete("too_large");
      }
      throw error;
    }
  }

  /**
   * Reads one list page by page until a page holds fewer than `PER_PAGE`
   * items (DEV has no total). With more than one page, the first page is read
   * again at the end and its first and last ids must equal the first read;
   * otherwise the list restarts, at most {@link ScanLimits.MAX_SCAN_RESTARTS}
   * times, and a list that never settles is an unstable scan. The item cap is
   * checked as the rows arrive so an oversized list stops early.
   */
  async function readList(
    fetchPage: (page: number) => Promise<DevArticleListItem[]>,
  ): Promise<DevArticleListItem[]> {
    for (let attempt = 0; attempt <= limits.MAX_SCAN_RESTARTS; attempt += 1) {
      const rows: DevArticleListItem[] = [];
      let firstPage: DevArticleListItem[] = [];
      let pageNo = 1;
      for (;;) {
        const at = pageNo;
        const batch = await call(() => fetchPage(at));
        if (pageNo === 1) firstPage = batch;
        rows.push(...batch);
        if (rows.length > limits.MAX_ITEMS) {
          throw new ScanIncomplete("too_large");
        }
        if (batch.length < PER_PAGE) break;
        pageNo += 1;
      }
      if (pageNo === 1) return rows;
      const again = await call(() => fetchPage(1));
      if (
        again[0]?.id === firstPage[0]?.id &&
        again[again.length - 1]?.id === firstPage[firstPage.length - 1]?.id
      ) {
        return rows;
      }
    }
    throw new ScanIncomplete("unstable");
  }

  /** Every article seen, de-duplicated by id across lists and reads. */
  const found = new Map<number, DevArticleListItem>();
  function admit(row: DevArticleListItem): void {
    if (!found.has(row.id)) found.set(row.id, row);
    if (found.size > limits.MAX_ITEMS) throw new ScanIncomplete("too_large");
  }

  async function run(): Promise<DevScanPage> {
    if (flavor === "public") {
      for (const username of scope.users) {
        for (const row of await readList((p) =>
          client.listUserArticles(username, p),
        )) {
          admit(row);
        }
      }
      for (const slug of scope.orgs) {
        for (const row of await readList((p) =>
          client.listOrgArticles(slug, p),
        )) {
          admit(row);
        }
      }
    } else if (scope.articleIds.length === 0) {
      // The public list is read for the name the key itself answers to, and
      // only when that is the stored account: a renamed or reassigned
      // username must never list someone else's articles. A rejected key
      // surfaces here too (the public list would not notice it).
      const me = await call(() => client.getMe());
      if (me.username.toLowerCase() !== input.username?.toLowerCase()) {
        throw new DevError("BAD_CREDENTIALS");
      }
      for (const row of await readList((p) =>
        client.listUserArticles(me.username, p),
      )) {
        admit(row);
      }
    }
    for (const id of scope.articleIds) {
      // Already read through a list: no request, and the hash is the same.
      if (found.has(id)) continue;
      // A 404 means the article is gone (or not published): skipped.
      const read = await call(() => client.getArticle(id));
      if (read !== null) admit(read);
    }

    const items = [...found.values()]
      .sort((a, b) => a.id - b.id)
      .map((row) => toConnectorItem(row));
    return {
      items,
      complete: true,
      reconcileMissing: true,
      checkpoint: null,
      warnings: [],
    };
  }

  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ScanIncomplete)) throw error;
    return {
      items: [],
      complete: true,
      reconcileMissing: false,
      checkpoint: null,
      warnings: [
        error.reason === "unstable"
          ? SCAN_UNSTABLE_WARNING
          : SCAN_NARROW_WARNING,
      ],
    };
  }
}
