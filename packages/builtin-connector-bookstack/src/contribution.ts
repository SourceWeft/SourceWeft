import type { ConnectorContribution } from "@sourceweft/capability-contracts";
import { MAX_SELECTED_ITEMS } from "./limits";

/**
 * A BookStack site base URL: https only, a DNS-style host (letters, digits,
 * dots and hyphens, so no userinfo, port, IPv6 literal, query or fragment) and
 * an optional subfolder path. The host's fetch refuses private addresses at
 * request time; this pattern only fixes the shape.
 *
 * The pattern still admits shapes that the site URL parser must reject: IPv4,
 * decimal numeric hosts, `localhost`, empty or malformed labels, `.` and `..`
 * path segments, and `//` inside the path.
 */
export const BOOKSTACK_SITE_URL_PATTERN =
  "^https://[A-Za-z0-9.-]{1,253}(/[A-Za-z0-9._~/-]{0,300})?$";

/**
 * A selection id is kind-qualified (`book:<id>`, `chapter:<id>` or
 * `page:<id>`) because book, chapter and page ids collide in meaning. `<id>`
 * is a BookStack integer id: no leading zero, at most ten digits. An item's
 * separate `kind` must equal the id prefix (the adapter checks that).
 */
export const BOOKSTACK_ID_PATTERN = "^(book|chapter|page):[1-9][0-9]{0,9}$";

/** A container that browse can open: a book or a chapter. */
const BOOKSTACK_CONTAINER_PATTERN = "^(book|chapter):[1-9][0-9]{0,9}$";

export const bookstackConnectorContribution = {
  id: "bookstack",
  title: "BookStack",
  // A BookStack API token (id and secret) the member enters; stored encrypted
  // as a connector account and never part of the configuration below.
  auth: { kind: "credential", scheme: "api_key" },
  sync: {
    supportsIncremental: false,
    defaultFrequencyMinutes: 360,
    minFrequencyMinutes: 60,
    resources: [
      {
        type: "bookstack_page",
        title: "Page",
        supportsDeleteDetection: true,
      },
    ],
  },
  actions: [
    {
      id: "bookstack.browse",
      title: "Browse BookStack",
      description:
        "List the books of a BookStack site, or the chapters and pages inside a book or chapter, so the user can choose what to index.",
      capabilities: ["connector_read"],
      risk: "low",
      requiresApproval: false,
      visibility: "internal",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          // Null or absent lists the books; a `book:<id>` or `chapter:<id>`
          // id opens that container. The backend's action validator does not
          // evaluate property-level `anyOf`, so the adapter re-checks the id.
          containerId: {
            anyOf: [
              { type: "null" },
              { type: "string", pattern: BOOKSTACK_CONTAINER_PATTERN },
            ],
          },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      id: "bookstack.search",
      title: "Search BookStack",
      description:
        "Search the books, chapters and pages of a BookStack site by name so the user can choose which to index.",
      capabilities: ["connector_read"],
      risk: "low",
      requiresApproval: false,
      visibility: "internal",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 200 },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      id: "bookstack.describe",
      title: "Describe BookStack items",
      description:
        "Return the name, kind and existence of the selected BookStack books, chapters and pages, identified by kind-qualified ids such as book:<id> or page:<id>.",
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
            items: { type: "string", pattern: BOOKSTACK_ID_PATTERN },
          },
        },
      },
    },
  ],
  // Non-secret configuration only: the site and what to index from it. An
  // empty `items` list indexes every published page the token can see.
  configSchema: {
    type: "object",
    additionalProperties: false,
    required: ["siteUrl"],
    properties: {
      siteUrl: { type: "string", pattern: BOOKSTACK_SITE_URL_PATTERN },
      items: {
        type: "array",
        default: [],
        maxItems: MAX_SELECTED_ITEMS,
        uniqueItems: true,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "kind"],
          properties: {
            id: { type: "string", pattern: BOOKSTACK_ID_PATTERN },
            kind: { type: "string", enum: ["book", "chapter", "page"] },
          },
        },
      },
    },
  },
  selection: {
    actions: {
      browse: "bookstack.browse",
      search: "bookstack.search",
      describe: "bookstack.describe",
    },
    kinds: ["book", "chapter", "page"],
    maxItems: MAX_SELECTED_ITEMS,
  },
} as const satisfies ConnectorContribution;
