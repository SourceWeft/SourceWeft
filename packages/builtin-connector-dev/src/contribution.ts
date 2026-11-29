import type { ConnectorContribution } from "@sourceweft/capability-contracts";
import { MAX_SELECTED_ITEMS } from "./limits";

/**
 * A selection id is kind-qualified: `user:<username>`, `org:<slug>` or
 * `article:<id>`, because a username, an organization slug and an article id
 * live in different namespaces. Usernames and slugs are stored lower-case;
 * `<id>` is a positive decimal of at most 10 digits. An item's separate `kind`
 * must equal the id prefix (the adapter checks that).
 */
export const DEV_ID_PATTERN =
  "^((user|org):[a-z0-9_]{1,30}|article:[1-9][0-9]{0,9})$";

/** A browse container is a user or an organization. */
export const DEV_CONTAINER_ID_PATTERN = "^(user|org):[a-z0-9_]{1,30}$";

/** An account item can only be one of the member's own articles. */
export const DEV_ARTICLE_ID_PATTERN = "^article:[1-9][0-9]{0,9}$";

const itemSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "kind"],
  properties: {
    id: { type: "string", pattern: DEV_ID_PATTERN },
    kind: { type: "string", enum: ["user", "org", "article"] },
  },
} as const;

/** `dev` selections: 1..500 entries. An empty list would mean "everything on
 * dev.to", so it is not a valid selection. `uniqueItems` compares whole
 * objects and an item holds only `id` and `kind`, so it is exactly uniqueness
 * by id. */
export const devItemsSchema = {
  type: "array",
  minItems: 1,
  maxItems: MAX_SELECTED_ITEMS,
  uniqueItems: true,
  items: itemSchema,
} as const;

/** `dev_account` selections: 0..500 article entries. An empty list means all
 * of the member's own articles, because the account is the scope. */
export const devAccountItemsSchema = {
  type: "array",
  default: [],
  maxItems: MAX_SELECTED_ITEMS,
  uniqueItems: true,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind"],
    properties: {
      id: { type: "string", pattern: DEV_ARTICLE_ID_PATTERN },
      kind: { type: "string", enum: ["article"] },
    },
  },
} as const;

/** The three selection actions, identical for both connectors apart from the
 * id prefix. */
export function devActions<const Id extends string>(id: Id) {
  return [
    {
      id: `${id}.browse` as const,
      title: "Browse DEV",
      description:
        "List the articles of a DEV user or organization, so the user can choose what to index.",
      capabilities: ["connector_read"],
      risk: "low",
      requiresApproval: false,
      visibility: "internal",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          containerId: {
            type: ["string", "null"],
            pattern: DEV_CONTAINER_ID_PATTERN,
          },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      id: `${id}.search` as const,
      title: "Search DEV",
      description:
        "Search the articles of DEV so the user can choose which to index.",
      capabilities: ["connector_read"],
      risk: "low",
      requiresApproval: false,
      visibility: "internal",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 300 },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      id: `${id}.describe` as const,
      title: "Describe DEV items",
      description:
        "Return the name, kind and existence of the selected DEV users, organizations and articles, identified by kind-qualified ids such as user:ben, org:devteam or article:42.",
      capabilities: ["connector_read"],
      risk: "low",
      requiresApproval: false,
      visibility: "internal",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ids"],
        properties: {
          ids: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { type: "string", pattern: DEV_ID_PATTERN },
          },
        },
      },
    },
  ] as const satisfies ConnectorContribution["actions"];
}

export function devSelection<const Id extends string>(id: Id) {
  return {
    actions: {
      browse: `${id}.browse` as const,
      search: `${id}.search` as const,
      describe: `${id}.describe` as const,
    },
    kinds: ["user", "org", "article"],
    maxItems: MAX_SELECTED_ITEMS,
  } as const satisfies NonNullable<ConnectorContribution["selection"]>;
}

// Shared pieces are checked with `as const satisfies` against the contribution
// field types so their arrays stay mutable tuples, as in an inline contribution.
export function devSync() {
  return {
    supportsIncremental: false,
    defaultFrequencyMinutes: 360,
    minFrequencyMinutes: 60,
    resources: [
      {
        type: "dev_article",
        title: "Article",
        supportsDeleteDetection: true,
      },
    ],
  } as const satisfies ConnectorContribution["sync"];
}

/** Published articles of DEV (dev.to) read through the public API: no
 * credential is stored or sent. */
export const devConnectorContribution = {
  id: "dev",
  title: "DEV Community",
  auth: { kind: "none" },
  sync: devSync(),
  actions: devActions("dev"),
  // Non-secret configuration only: what to index.
  configSchema: {
    type: "object",
    additionalProperties: false,
    required: ["items"],
    properties: {
      items: devItemsSchema,
    },
  },
  selection: devSelection("dev"),
} as const satisfies ConnectorContribution;
