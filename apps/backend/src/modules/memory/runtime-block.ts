import type { MemoryScope } from "@sourceweft/contracts/memory";
import { evaluateMemoryEligibility } from "./eligibility";
import { listMemories } from "./service";

export type RuntimeMemory = {
  id: string;
  scope: MemoryScope;
  content: string;
};

/**
 * The memories one chat turn may read: none when long-term memory does not
 * apply to it, otherwise everything live in both of the caller's scopes (the
 * save limits bound the size). The identity and `unattended` must come from the
 * server's prepared turn. Failed reads throw, so a turn never runs silently
 * without memories it should have had.
 */
export async function loadRuntimeMemories(input: {
  userId: string;
  teamId: string;
  workspaceId: string;
  threadId: string;
  unattended: boolean;
}): Promise<RuntimeMemory[]> {
  const { userId, teamId, workspaceId, threadId, unattended } = input;
  const eligibility = await evaluateMemoryEligibility({
    userId,
    workspaceId,
    threadId,
    unattended,
  });
  if (!eligibility.ok) return [];
  const { user, workspace } = await listMemories({
    userId,
    teamId,
    workspaceId,
  });
  return [...user, ...workspace].map(({ id, scope, content }) => ({
    id,
    scope,
    content,
  }));
}
