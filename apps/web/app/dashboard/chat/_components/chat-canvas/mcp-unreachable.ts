import {
  readMcpUnavailableInstalls,
  type McpUnavailableServer,
} from "@sourceweft/contracts";
import type { VersionedMessageGroup } from "./types";

/** Servers a retry reached after the reply named by `replyKey`. */
export type McpReachedAgain = { replyKey: string; installIds: string[] };

function latestReply(messageGroups: ReadonlyArray<VersionedMessageGroup>) {
  let latest: VersionedMessageGroup | undefined;
  for (const group of messageGroups) {
    if (group.role === "assistant") latest = group;
  }
  return latest;
}

/** Names the latest reply and its version, so a newer one starts clean. */
export function latestReplyKey(
  messageGroups: ReadonlyArray<VersionedMessageGroup>,
) {
  const reply = latestReply(messageGroups);
  return reply ? `${reply.groupId}:${reply.latestVersionId}` : "";
}

/**
 * The selected MCP servers the latest reply was written without. Empty once
 * the person has turned those servers off, once a retry reached them, or once
 * a later reply did.
 */
export function unreachableMcpServers(input: {
  messageGroups: ReadonlyArray<VersionedMessageGroup>;
  selectedInstallIds: ReadonlyArray<string>;
  selectedToolIds: ReadonlyArray<string>;
  reachedAgain?: McpReachedAgain | null;
}): McpUnavailableServer[] {
  const anySelected =
    input.selectedInstallIds.length > 0 || input.selectedToolIds.length > 0;
  if (!anySelected) return [];
  const servers = readMcpUnavailableInstalls(
    latestReply(input.messageGroups)?.versions.at(-1)?.thinkingSteps,
  );
  const reached =
    input.reachedAgain?.replyKey === latestReplyKey(input.messageGroups)
      ? input.reachedAgain.installIds
      : [];
  // A server chosen tool by tool is not in the install list, and an older
  // reply recorded no ids; both still count while anything is selected.
  return servers.filter(
    (server) =>
      !(server.installId && reached.includes(server.installId)) &&
      (!server.installId ||
        input.selectedInstallIds.includes(server.installId) ||
        input.selectedToolIds.length > 0),
  );
}
