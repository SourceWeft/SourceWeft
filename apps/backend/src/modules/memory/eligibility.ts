import { and, eq } from "drizzle-orm";
import { db, threads, workspaces } from "@sourceweft/db";
import { ContentError } from "../content/errors";
import { findActiveShareByTarget } from "../sharing/store";
import { userSettingsService } from "../user-settings";
import { requireContentWorkspace } from "../workspace";
import {
  decideMemoryEligibility,
  type MemoryEligibility,
  type MemoryEligibilityFacts,
} from "./decision";

async function findThreadFacts(input: {
  workspaceId: string;
  threadId: string;
}): Promise<MemoryEligibilityFacts["thread"]> {
  const [row] = await db
    .select({
      origin: threads.origin,
      parentThreadId: threads.parentThreadId,
      createdBy: threads.createdBy,
      visibility: threads.visibility,
      memoryEnabled: threads.memoryEnabled,
      workspaceMemoryEnabled: workspaces.memoryEnabled,
    })
    .from(threads)
    .innerJoin(workspaces, eq(workspaces.id, threads.workspaceId))
    .where(
      and(
        eq(threads.id, input.threadId),
        eq(threads.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function isWorkspaceMember(input: {
  workspaceId: string;
  userId: string;
}) {
  try {
    await requireContentWorkspace(input);
    return true;
  } catch (error) {
    if (error instanceof ContentError && error.code === "WORKSPACE_NOT_FOUND") {
      return false;
    }
    throw error;
  }
}

async function readFacts(input: {
  userId: string;
  workspaceId: string;
  threadId: string;
}): Promise<MemoryEligibilityFacts> {
  const { userId, workspaceId, threadId } = input;
  const [thread, shareLink, userSettings, isMember] = await Promise.all([
    findThreadFacts({ workspaceId, threadId }),
    // Any unrevoked link counts, expired or private ones included.
    findActiveShareByTarget({ targetType: "thread", targetId: threadId }),
    userSettingsService.getUserSettings({ userId }),
    isWorkspaceMember({ workspaceId, userId }),
  ]);
  return {
    thread,
    hasShareLink: shareLink !== null,
    userMemoryEnabled: userSettings.settings.memory.enabled,
    isMember,
  };
}

/**
 * The one answer to "does long-term memory apply to this turn?". Memory is
 * private to a person, so it applies only to their own private, unshared,
 * attended, top-level chat. Everything but `unattended` is read from the
 * database on each call: a chat can be shared, or a member removed, between two
 * turns. A failed read throws, so no caller can mistake it for a yes.
 */
export async function evaluateMemoryEligibility(input: {
  userId: string;
  workspaceId: string;
  threadId: string;
  unattended: boolean;
}): Promise<MemoryEligibility> {
  return decideMemoryEligibility(input, () => readFacts(input));
}
