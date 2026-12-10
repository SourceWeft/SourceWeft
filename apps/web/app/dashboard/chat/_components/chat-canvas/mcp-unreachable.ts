import {
  readMcpUnavailableInstalls,
  type McpUnavailableServer,
} from "@sourceweft/contracts";
import type { VersionedMessageGroup } from "./types";

/**
 * The selected MCP servers the latest reply was written without. Empty once
 * the person has turned those servers off, or once a later reply reached them.
 */
export function unreachableMcpServers(input: {
  messageGroups: ReadonlyArray<VersionedMessageGroup>;
  selectedInstallIds: ReadonlyArray<string>;
  selectedToolIds: ReadonlyArray<string>;
}): McpUnavailableServer[] {
  const anySelected =
    input.selectedInstallIds.length > 0 || input.selectedToolIds.length > 0;
  if (!anySelected) return [];
  let latestReply: VersionedMessageGroup | undefined;
  for (const group of input.messageGroups) {
    if (group.role === "assistant") latestReply = group;
  }
  const servers = readMcpUnavailableInstalls(
    latestReply?.versions.at(-1)?.thinkingSteps,
  );
  // A server chosen tool by tool is not in the install list, and an older
  // reply recorded no ids; both still count while anything is selected.
  return servers.filter(
    (server) =>
      !server.installId ||
      input.selectedInstallIds.includes(server.installId) ||
      input.selectedToolIds.length > 0,
  );
}
