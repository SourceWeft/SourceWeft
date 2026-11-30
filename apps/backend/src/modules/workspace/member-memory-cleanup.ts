import { logger } from "../../shared/logger";
import { resolveWorkspaceAccessRecord } from "./store";

/**
 * Called after a membership row is removed from one workspace. Deletes the
 * person's memories of that workspace unless they can still work in it: an
 * organization member who loses an override on the shared workspace keeps their
 * derived access, and keeps what is remembered there.
 */
export async function deleteMemoriesAfterWorkspaceRemoval(input: {
  userId: string;
  teamId: string;
  workspaceId: string;
}): Promise<void> {
  try {
    const access = await resolveWorkspaceAccessRecord({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    if (access && access.role !== null) {
      return;
    }

    const { deleteMemberMemories } = await import("../memory");
    await deleteMemberMemories(input);
  } catch (error) {
    logger.error("memory_workspace_member_cleanup_failed", {
      workspaceId: input.workspaceId,
      userId: input.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
