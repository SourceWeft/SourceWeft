/**
 * Hard deletion of memories whose owner, team or membership is going away.
 * Nothing cascades to `user_memories` from the auth tables or from workspace
 * memberships, so the code that removes those calls these. Stored versions go
 * with their memory through the database cascade. Each returns the number of
 * memories removed.
 */
import { and, eq, inArray } from "drizzle-orm";
import {
  memoryExtractionCalls,
  memoryExtractionCursors,
  threads,
} from "@sourceweft/db";
import {
  db,
  lockUserForWrite,
  type MemoryExecutor,
  userMemories,
} from "./repository";

/**
 * Extraction bookkeeping goes with the memories: the cursors that mark how far
 * a chat was read and the call records behind the daily cap. A team (and
 * optionally one workspace) limits the removal to the chats inside it; with
 * only a user it removes everything that person has.
 */
async function deleteExtractionRecords(
  executor: MemoryExecutor,
  filter: { userId?: string; teamId?: string; workspaceId?: string },
): Promise<void> {
  // Without a user or a team filter the deletes below would have no WHERE and
  // wipe every cursor and call record in the table. A `workspaceId` on its own
  // only narrows the team's chats, so it is not enough on its own.
  if (filter.userId === undefined && filter.teamId === undefined) {
    throw new Error(
      "deleteExtractionRecords needs a userId or teamId filter; refusing to delete all extraction records",
    );
  }
  const chats =
    filter.teamId !== undefined
      ? executor
          .select({ id: threads.id })
          .from(threads)
          .where(
            and(
              eq(threads.teamId, filter.teamId),
              filter.workspaceId !== undefined
                ? eq(threads.workspaceId, filter.workspaceId)
                : undefined,
            ),
          )
      : undefined;
  await executor
    .delete(memoryExtractionCursors)
    .where(
      and(
        filter.userId !== undefined
          ? eq(memoryExtractionCursors.userId, filter.userId)
          : undefined,
        chats ? inArray(memoryExtractionCursors.threadId, chats) : undefined,
      ),
    );
  await executor
    .delete(memoryExtractionCalls)
    .where(
      and(
        filter.userId !== undefined
          ? eq(memoryExtractionCalls.userId, filter.userId)
          : undefined,
        chats ? inArray(memoryExtractionCalls.threadId, chats) : undefined,
      ),
    );
}

/** Every memory a person owns, in both scopes, for account deletion. */
export async function deleteUserMemories(userId: string): Promise<number> {
  return db.transaction(async (tx) => {
    // Waits for a save still in flight, so its row is not missed.
    await lockUserForWrite(tx, userId);
    const rows = await tx
      .delete(userMemories)
      .where(eq(userMemories.userId, userId))
      .returning({ id: userMemories.id });
    await deleteExtractionRecords(tx, { userId });
    return rows.length;
  });
}

/**
 * Every member's workspace memories in a team that is being deleted. `user`
 * memories carry no team and follow their owner.
 */
export async function deleteTeamMemories(teamId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .delete(userMemories)
      .where(eq(userMemories.teamId, teamId))
      .returning({ id: userMemories.id });
    await deleteExtractionRecords(tx, { teamId });
    return rows.length;
  });
}

/**
 * One person's workspace memories in a team, or in one of its workspaces when
 * `workspaceId` is given. Their `user` memories are never touched.
 */
export async function deleteMemberMemories(input: {
  userId: string;
  teamId: string;
  workspaceId?: string;
}): Promise<number> {
  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, input.userId);
    const rows = await tx
      .delete(userMemories)
      .where(
        and(
          eq(userMemories.userId, input.userId),
          eq(userMemories.scope, "workspace"),
          eq(userMemories.teamId, input.teamId),
          // Only an omitted id means the whole team: an empty one matches none.
          input.workspaceId !== undefined
            ? eq(userMemories.workspaceId, input.workspaceId)
            : undefined,
        ),
      )
      .returning({ id: userMemories.id });
    await deleteExtractionRecords(tx, {
      userId: input.userId,
      teamId: input.teamId,
      workspaceId: input.workspaceId,
    });
    return rows.length;
  });
}
