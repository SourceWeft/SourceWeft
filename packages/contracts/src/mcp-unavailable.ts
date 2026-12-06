/**
 * The thinking step a turn records when it ran without a selected MCP server
 * that could not be reached. The chat reads it to show a notice.
 */
export const MCP_UNAVAILABLE_STEP_ID = "mcp-unavailable";
export const MCP_UNAVAILABLE_METADATA_KEY = "mcpUnavailableServers";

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
