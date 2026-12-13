/**
 * The thinking step a turn records when it ran without a selected MCP server
 * that could not be reached. The chat reads it to mark those servers where
 * tools are chosen.
 */
export const MCP_UNAVAILABLE_STEP_ID = "mcp-unavailable";
export const MCP_UNAVAILABLE_METADATA_KEY = "mcpUnavailableServers";
/** Install ids, in the same order as the names. Absent on older turns. */
export const MCP_UNAVAILABLE_INSTALL_IDS_KEY = "mcpUnavailableInstallIds";

export type McpUnavailableServer = { installId?: string; name: string };

/** The names of the servers the turn ran without; empty for any other turn. */
export function readMcpUnavailableServers(
  steps:
    | ReadonlyArray<{ id: string; metadata?: Record<string, unknown> }>
    | undefined,
): string[] {
  const value = steps?.find((step) => step.id === MCP_UNAVAILABLE_STEP_ID)
    ?.metadata?.[MCP_UNAVAILABLE_METADATA_KEY];
  return Array.isArray(value)
    ? value.filter(
        (name): name is string =>
          typeof name === "string" && name.trim().length > 0,
      )
    : [];
}

/**
 * The servers the turn ran without, each with its install id when the turn
 * recorded one. A turn whose ids do not line up with its names has none.
 */
export function readMcpUnavailableInstalls(
  steps:
    | ReadonlyArray<{ id: string; metadata?: Record<string, unknown> }>
    | undefined,
): McpUnavailableServer[] {
  const metadata = steps?.find(
    (step) => step.id === MCP_UNAVAILABLE_STEP_ID,
  )?.metadata;
  const names = metadata?.[MCP_UNAVAILABLE_METADATA_KEY];
  if (!Array.isArray(names)) return [];
  const ids = metadata?.[MCP_UNAVAILABLE_INSTALL_IDS_KEY];
  const aligned = Array.isArray(ids) && ids.length === names.length;
  return names.flatMap((name, index): McpUnavailableServer[] => {
    if (typeof name !== "string" || name.trim().length === 0) return [];
    const id = aligned ? ids[index] : undefined;
    return [
      typeof id === "string" && id.length > 0
        ? { installId: id, name }
        : { name },
    ];
  });
}
