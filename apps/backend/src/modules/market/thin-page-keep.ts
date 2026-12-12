/**
 * Thin pages (`mcpThinPageOf`) that stay in search: the ones Google Search
 * showed at least once in the three months before the rule was introduced
 * (Search Console page list read 2026-11-21, thin as of 2026-12-12). A page
 * that already draws searches is not removed by a rule about pages nobody
 * finds. The list is a fixed snapshot; an entry stops mattering once its
 * server has a README or a tool list.
 */
export const MCP_THIN_PAGE_KEEP_IDENTIFIERS: readonly string[] = [];
