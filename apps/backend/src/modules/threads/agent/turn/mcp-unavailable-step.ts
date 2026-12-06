import {
  MCP_UNAVAILABLE_METADATA_KEY,
  MCP_UNAVAILABLE_STEP_ID,
} from "@sourceweft/contracts";
import type { ThinkingStepTrace } from "../..";

export function buildMcpUnavailableStep(
  installs: ReadonlyArray<{ name: string }>,
): Omit<ThinkingStepTrace, "sequence"> {
  const names = installs.map((install) => install.name);
  return {
    id: MCP_UNAVAILABLE_STEP_ID,
    kind: "state",
    title: "MCP server unavailable",
    status: "completed",
    items: names.map((name) => `${name} could not be reached`),
    metadata: { [MCP_UNAVAILABLE_METADATA_KEY]: names },
  };
}
