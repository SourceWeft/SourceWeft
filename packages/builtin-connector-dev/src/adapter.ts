import type {
  ConnectorActionInput,
  ConnectorActionResult,
  ConnectorAdapter,
  ConnectorCredentialInput,
  ConnectorDiscoverInput,
  ConnectorDiscoveryPage,
  ConnectorExtractInput,
  ConnectorExtractedContent,
  ConnectorSyncReadinessResult,
} from "@sourceweft/contracts";
import type { ConnectorPublicFetchScope } from "@sourceweft/contracts/capability-host-services";
import {
  mapDevError,
  readinessFailure,
  unsupportedActionError,
} from "./adapter-error";
import { toBackendDevManifest } from "./backend-manifest";
import { createDevClient, type ClientLimits, type DevClient } from "./client";
import { DEV_ARTICLE_ID_PATTERN, DEV_ID_PATTERN } from "./contribution";
import { DevError } from "./errors";
import { extractDevArticle } from "./extract";
import { devCredentialIdentity, parseStoredCredential } from "./identity";
import {
  ACTION_DEADLINE_MS,
  MAX_READINESS_LOOKUPS,
  MAX_SELECTED_ITEMS,
} from "./limits";
import { toBackendDevAccountManifest } from "./login-backend-manifest";
import { scanDev, type ScanLimits } from "./scan";
import {
  browseSelection,
  describeSelection,
  searchSelection,
  type SelectionContext,
} from "./selection";
import { resolveScope, type SelectionItem } from "./selection-scope";

export { DevAdapterError } from "./adapter-error";

/** Limits a test may lower; all default to the package constants. The scan and
 * client limit shapes are disjoint (`MAX_REQUESTS` vs `maxRequests`), and
 * `ACTION_DEADLINE_MS` bounds one selection action. */
export type DevAdapterLimits = Partial<
  ScanLimits & ClientLimits & { ACTION_DEADLINE_MS: number }
>;

type CommonInput = {
  logger?: { warn?(message: string, meta?: Record<string, unknown>): void };
  now?: () => number;
  limits?: DevAdapterLimits;
};

export type DevAdapterInput =
  | ({
      flavor: "public";
      /** A public-internet-only fetch scope; opened per operation, closed after. */
      publicFetch: () => ConnectorPublicFetchScope;
    } & CommonInput)
  | ({
      flavor: "account";
      /** A credentialed fetch scope; opened per operation, closed after. */
      credentialedFetch: () => ConnectorPublicFetchScope;
    } & CommonInput);

/** Logged (with the fixed notice, never any selection or DEV data) when a scan
 * stopped early and therefore archived nothing. */
const SCAN_INCOMPLETE_EVENT = "DEV scan incomplete";

const ITEM_ID = new RegExp(DEV_ID_PATTERN);
const ARTICLE_ID = new RegExp(DEV_ARTICLE_ID_PATTERN);
const ITEM_KINDS: ReadonlySet<string> = new Set(["user", "org", "article"]);

function configInvalid(): DevError {
  return new DevError("CONFIG_INVALID");
}

type ResolvedConfig = {
  /** The kind-qualified selection. Never empty for the public flavor. */
  selection: SelectionItem[];
};

/**
 * Parses the non-secret config. The backend validator ignores `minItems`,
 * `maxItems` and uniqueness, so every bound is enforced here: the public
 * flavor needs 1..500 items (an empty selection cannot mean "everything on
 * dev.to"), the account flavor 0..500 article items (empty means all of the
 * member's own articles). Each `id` must match the id pattern and its prefix
 * must equal `kind`; ids are unique. `includeUnpublished: true` is refused
 * until it is built, never silently ignored. Anything malformed is
 * `CONFIG_INVALID`; nothing of the input is echoed.
 */
function resolveConfig(
  config: Record<string, unknown>,
  account: boolean,
): ResolvedConfig {
  const raw = config.items;
  const items = raw === undefined && account ? [] : raw;
  if (
    !Array.isArray(items) ||
    items.length > MAX_SELECTED_ITEMS ||
    (!account && items.length === 0)
  ) {
    throw configInvalid();
  }
  const selection: SelectionItem[] = [];
  const seen = new Set<string>();
  for (const entry of items) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw configInvalid();
    }
    const keys = Object.keys(entry);
    const { id, kind } = entry as Record<string, unknown>;
    if (
      keys.length !== 2 ||
      typeof id !== "string" ||
      !(account ? ARTICLE_ID : ITEM_ID).test(id) ||
      typeof kind !== "string" ||
      !ITEM_KINDS.has(kind) ||
      // The kind must be the id's own prefix: an article id is never a user.
      id.slice(0, id.indexOf(":")) !== kind ||
      seen.has(id)
    ) {
      throw configInvalid();
    }
    seen.add(id);
    selection.push({ id, kind });
  }

  if (account && config.includeUnpublished !== undefined) {
    if (typeof config.includeUnpublished !== "boolean") throw configInvalid();
    // Unpublished articles are not read yet: refuse rather than ignore.
    if (config.includeUnpublished) throw configInvalid();
  }
  return { selection };
}

export function createDevAdapter(input: DevAdapterInput): ConnectorAdapter {
  const account = input.flavor === "account";
  const openScope =
    input.flavor === "public" ? input.publicFetch : input.credentialedFetch;
  const connectorId = account ? "dev_account" : "dev";
  const getManifest = account
    ? toBackendDevAccountManifest
    : toBackendDevManifest;
  const { logger, now, limits } = input;
  const deadlineMs = limits?.ACTION_DEADLINE_MS ?? ACTION_DEADLINE_MS;

  /** The stored key of the account flavor, or undefined for the public one
   * (which never has a key, and is never given an empty one). A malformed token
   * is a credential failure before any request. */
  function keyFor(accessToken: string): { apiKey?: string; username?: string } {
    if (!account) return {};
    const { secret, username } = parseStoredCredential(accessToken);
    return { apiKey: secret, username };
  }

  type Operation<T> = (context: {
    client: DevClient;
    resolved: ResolvedConfig;
    username: string | undefined;
  }) => Promise<T>;

  /**
   * Runs `operation` with a fresh client over a fresh fetch scope and closes the
   * scope afterwards, however the operation ends. The client's request ceiling
   * and the scan's request budget are per instance, so one client never spans
   * two operations. Config and credential are resolved before the scope opens,
   * so invalid config or a rejected credential never opens one. A `deadlineMs`
   * operation shares one wall-clock budget: aborting makes the client fail with
   * `SITE_UNREACHABLE`. DEV-layer failures stay {@link DevError}s here; callers
   * decide how they cross the boundary. A selection action does not read the
   * config (`readConfig: false`): the member picks what to index before the
   * connector holds a valid selection, so an empty `items` must not stop the
   * browser.
   */
  async function useClient<T>(
    source: { config: Record<string, unknown>; accessToken: string },
    operation: Operation<T>,
    options: { deadlineMs?: number; readConfig?: boolean } = {},
  ): Promise<T> {
    const resolved =
      options.readConfig === false
        ? { selection: [] }
        : resolveConfig(source.config, account);
    const { apiKey, username } = keyFor(source.accessToken);
    const scope = openScope();
    const controller =
      options.deadlineMs === undefined ? undefined : new AbortController();
    const timer =
      controller === undefined
        ? undefined
        : setTimeout(() => controller.abort(), options.deadlineMs);
    try {
      const client = createDevClient({
        fetch: scope.fetch,
        ...(apiKey === undefined ? {} : { apiKey }),
        now,
        limits,
        signal: controller?.signal,
      });
      return await operation({ client, resolved, username });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // Stops anything an early exit left in flight before the scope closes.
      controller?.abort();
      await scope.close();
    }
  }

  async function withClient<T>(
    source: { config: Record<string, unknown>; accessToken: string },
    operation: Operation<T>,
    options?: { deadlineMs?: number; readConfig?: boolean },
  ): Promise<T> {
    try {
      return await useClient(source, operation, options);
    } catch (error) {
      return mapDevError(error);
    }
  }

  async function* pages(
    source: ConnectorDiscoverInput,
  ): AsyncGenerator<ConnectorDiscoveryPage> {
    let page: ConnectorDiscoveryPage;
    try {
      page = await useClient(source, async ({ client, resolved, username }) => {
        const { warnings, ...rest } = await scanDev({
          client,
          flavor: input.flavor,
          ...(username === undefined ? {} : { username }),
          items: resolved.selection,
          now,
          limits,
        });
        for (const notice of warnings) {
          logger?.warn?.(SCAN_INCOMPLETE_EVENT, { notice });
        }
        return rest;
      });
    } catch (error) {
      return mapDevError(error);
    }
    yield page;
  }

  /**
   * Readiness looks up the selected users and organizations only, the first
   * {@link MAX_READINESS_LOOKUPS} of them in selection order (users, then
   * organizations, each in the order selected), and the first missing one is
   * `NOT_FOUND`. Selected articles are deliberately not looked up: a gone
   * article is skipped by the scan by design, so a lookup adds nothing, and
   * for the account flavor the public read would wrongly fail an own
   * unpublished article. Items beyond the bound are left to the scan: an
   * unknown organization then aborts the scan with `NOT_FOUND` (its list route
   * 404s), an unknown username lists as empty. The bound keeps the lookups
   * (one request each at the request gap) inside the action deadline; an
   * overrun is a thrown `SITE_UNREACHABLE`, never a silent "ready".
   */
  async function verifySelection(
    client: DevClient,
    selection: SelectionItem[],
  ): Promise<void> {
    const lookups = selection
      .filter((item) => item.kind === "user" || item.kind === "org")
      .slice(0, MAX_READINESS_LOOKUPS);
    const scope = resolveScope(lookups);
    for (const name of scope.users) {
      if ((await client.getUser(name)) === null)
        throw new DevError("NOT_FOUND");
    }
    for (const slug of scope.orgs) {
      if ((await client.getOrg(slug)) === null) throw new DevError("NOT_FOUND");
    }
  }

  /** One selection action: a fresh client over a fresh scope under the action
   * deadline, whatever the config holds. */
  const selectionAction = (
    source: ConnectorActionInput,
    run: (context: SelectionContext) => Promise<unknown>,
  ): Promise<ConnectorActionResult> =>
    withClient(
      source,
      async ({ client, username }) => ({
        result: (await run({
          client,
          flavor: input.flavor,
          ...(username === undefined ? {} : { username }),
          request: source.request,
          now,
          deadlineMs,
        })) as Record<string, unknown>,
      }),
      { deadlineMs, readConfig: false },
    );

  const adapter: ConnectorAdapter = {
    capabilityId: "sourceweft/dev",
    getManifest,

    async checkSyncReadiness(
      source: ConnectorDiscoverInput,
    ): Promise<ConnectorSyncReadinessResult> {
      try {
        return await useClient(
          source,
          async ({ client, resolved, username }) => {
            if (account) {
              // The key must belong to the stored account: a key that works
              // for another user is as unusable as a rejected one.
              const me = await client.getMe();
              if (me.username.toLowerCase() !== username?.toLowerCase()) {
                throw new DevError("BAD_CREDENTIALS");
              }
            }
            await verifySelection(client, resolved.selection);
            return { ready: true };
          },
          { deadlineMs },
        );
      } catch (error) {
        const result = readinessFailure(error);
        if (result) return result;
        throw error;
      }
    },

    discover(source: ConnectorDiscoverInput) {
      return (async function* () {
        for await (const page of pages(source)) {
          for (const item of page.items) yield item;
        }
      })();
    },

    discoverPages(source: ConnectorDiscoverInput) {
      return pages(source);
    },

    extract(source: ConnectorExtractInput): Promise<ConnectorExtractedContent> {
      return withClient(source, ({ client }) =>
        extractDevArticle({ client, externalId: source.item.externalId }),
      );
    },

    async executeAction(
      source: ConnectorActionInput,
    ): Promise<ConnectorActionResult> {
      switch (source.actionType) {
        case `${connectorId}.browse`:
          return selectionAction(source, browseSelection);
        case `${connectorId}.search`:
          return selectionAction(source, searchSelection);
        case `${connectorId}.describe`:
          return selectionAction(source, describeSelection);
        default:
          throw unsupportedActionError();
      }
    },
  };

  if (account) {
    adapter.credentialIdentity = (
      config: Record<string, unknown>,
      credential: ConnectorCredentialInput,
    ): string => {
      try {
        return devCredentialIdentity(config, credential);
      } catch (error) {
        return mapDevError(error);
      }
    };
  }
  return adapter;
}
