import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  marketMcpOwnerOverrides,
  marketMcpToolRevisions,
  mcpServers,
  mcpServerVersions,
} from "@sourceweft/db";
import { MCP_THIN_PAGE_KEEP_IDENTIFIERS } from "./thin-page-keep";

/**
 * A thin page: a public server whose shown version has no README text and no
 * tool list from any source. The page then holds only the registry's name and
 * one-line description and what a model wrote from them, so it stays out of
 * search (`noindex`, left out of the sitemap) and the scheduler writes no AI
 * overview for it unless a workspace installed the server.
 *
 * The rule errs towards keeping a page in search:
 * - a README still being fetched (`pending`) is not "no README";
 * - a tool list counts whichever source has it: the version's manifest, the
 *   server's metadata, an owner's submission, or the newest platform or
 *   member revision that was not withdrawn;
 * - `MCP_THIN_PAGE_KEEP_IDENTIFIERS` stay in search whatever they hold.
 *
 * A page leaves the rule by itself once a README or a tool list arrives.
 */

// A raw `sql` FROM renders an alias by its name alone, so the tables are named
// in the FROM and the aliases only supply the column references.
const SERVERS = "thin_page_servers";
const VERSIONS = "thin_page_versions";
const REVISIONS = "thin_page_revisions";
const NEWER_REVISIONS = "thin_page_newer_revisions";
const SHOWN = "thin_page_shown";
const servers = alias(mcpServers, SERVERS);
const versions = alias(mcpServerVersions, VERSIONS);
const revisions = alias(marketMcpToolRevisions, REVISIONS);
const newerRevisions = alias(marketMcpToolRevisions, NEWER_REVISIONS);

/** `json` (a manifest or a server's metadata) lists at least one tool. */
const listsTools = (json: unknown) => sql`coalesce((
  (jsonb_typeof(${json} -> 'tools') = 'array'
    and jsonb_array_length(${json} -> 'tools') > 0)
  or (jsonb_typeof(${json} -> 'toolsCount') = 'number'
    and (${json} ->> 'toolsCount')::numeric >= 1)
), false)`;

// One array parameter, not a thousand: the list is long.
const keepCondition =
  MCP_THIN_PAGE_KEEP_IDENTIFIERS.length > 0
    ? sql`and ${servers.identifier} <> all(${sql.param([
        ...MCP_THIN_PAGE_KEEP_IDENTIFIERS,
      ])}::text[])`
    : sql``;

/**
 * The rule itself, over one `thin_page_servers` row and its shown
 * `thin_page_versions` row. `octet_length` reads a stored text's size without
 * loading it.
 */
const thinCondition = sql`
  ${versions.readmeStatus} <> 'pending'
  and not (
    ${versions.readmeStatus} = 'ok'
    and coalesce(octet_length(${versions.readmeMd}), 0) > 0
  )
  and not ${listsTools(servers.metadataJson)}
  and not ${listsTools(versions.manifestJson)}
  and not exists (
    select 1 from ${marketMcpOwnerOverrides}
    where ${marketMcpOwnerOverrides.serverId} = ${servers.id}
      and jsonb_typeof(${marketMcpOwnerOverrides.toolsJson}) = 'array'
      and jsonb_array_length(${marketMcpOwnerOverrides.toolsJson}) > 0
  )
  and not exists (
    select 1 from ${marketMcpToolRevisions} as ${sql.identifier(REVISIONS)}
    where ${revisions.itemId} = ${servers.id}
      and not ${revisions.withdrawn}
      and ${revisions.toolsCount} > 0
      and not exists (
        select 1
        from ${marketMcpToolRevisions} as ${sql.identifier(NEWER_REVISIONS)}
        where ${newerRevisions.itemId} = ${revisions.itemId}
          and ${newerRevisions.source} = ${revisions.source}
          and ${newerRevisions.revision} > ${revisions.revision}
      )
  )
  ${keepCondition}
`;

/**
 * True when version `versionId` (a value or a column reference) is the page of
 * a thin server. The caller passes the version the catalog shows.
 */
export function mcpThinPageOf(versionId: unknown): SQL<boolean> {
  return sql<boolean>`exists (
    select 1
    from ${mcpServerVersions} as ${sql.identifier(VERSIONS)}
    inner join ${mcpServers} as ${sql.identifier(SERVERS)}
      on ${servers.id} = ${versions.serverId}
    where ${versions.id} = ${versionId}
      and ${thinCondition}
  )`;
}

/**
 * The ids of the public servers `mcpThinPageOf` is true for, as one
 * uncorrelated subquery the database computes once per statement. The shown
 * versions are picked first from columns stored in the row, so a manifest is
 * read only for the version a page shows.
 */
export function mcpThinPageServerIds(): SQL {
  return sql`(
    with ${sql.identifier(SHOWN)} as materialized (
      select distinct on (${versions.serverId})
        ${versions.id} as version_id
      from ${mcpServerVersions} as ${sql.identifier(VERSIONS)}
      inner join ${mcpServers} as ${sql.identifier(SERVERS)}
        on ${servers.id} = ${versions.serverId}
      where ${versions.status} = 'published'
        and ${servers.status} = 'published'
        and ${servers.visibility} = 'public'
      order by ${versions.serverId},
        ${versions.publishedAt} desc,
        ${versions.createdAt} desc
    )
    select ${versions.serverId}
    from ${sql.identifier(SHOWN)}
    inner join ${mcpServerVersions} as ${sql.identifier(VERSIONS)}
      on ${versions.id} = ${sql.identifier(SHOWN)}.version_id
    inner join ${mcpServers} as ${sql.identifier(SERVERS)}
      on ${servers.id} = ${versions.serverId}
    where ${thinCondition}
  )`;
}
