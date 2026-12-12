/**
 * Hard deletion of memories whose owner, team or membership is going away.
 * Nothing cascades to `user_memories` from the auth tables or from workspace
 * memberships, so the code that removes those calls these. Stored versions go
 * with their memory through the database cascade. Each returns the number of
 * memories removed.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  memoryExtractionCalls,
  memoryExtractionCursors,
  memoryTidyRuns,
  threads,
} from "@sourceweft/db";
import {
  db,
  lockUserForWrite,
  type MemoryExecutor,
  userMemories,
} from "./repository";

/**
 * Extraction bookkeeping around the memories being removed: the cursors that
 * mark how far a chat was read, the call records behind the daily cap, and the
 * extraction floor. A team (and optionally one workspace) limits the removal to
 * the chats inside it; with only a user it covers everything that person has.
 *
 * Deleting a cursor makes the sweep re-read a chat from `memory_extract_after`,
 * so that floor is moved to now first — otherwise old text (said while a chat
 * was shared, say) would be re-opened. The call records are the member's daily
 * cap for the last 24h, so they are kept unless the account itself is gone
 * (`accountDeletion`): deleting them for a member who merely left a workspace
 * would reset their cap everywhere else.
 */
async function deleteExtractionRecords(
  executor: MemoryExecutor,
  filter: { userId?: string; teamId?: string; workspaceId?: string },
  options: { accountDeletion?: boolean } = {},
): Promise<void> {
  // Without a user or a team filter the deletes below would have no WHERE and
  // wipe every cursor and call record in the table. A `workspaceId` on its own
  // only narrows the team's chats, so it is not enough on its own.
  if (filter.userId === undefined && filter.teamId === undefined) {
    throw new Error(
      "deleteExtractionRecords needs a userId or teamId filter; refusing to delete all extraction records",
    );
  }
  // The threads whose cursors this call deletes — the same set whose floor must
  // move. (A cursor's `userId` is its thread's creator, so filtering threads by
  // `created_by`, team and workspace matches the cursor filter below.)
  await executor
    .update(threads)
    .set({ memoryExtractAfter: sql`now()` })
    .where(
      and(
        filter.userId !== undefined
          ? eq(threads.createdBy, filter.userId)
          : undefined,
        filter.teamId !== undefined
          ? eq(threads.teamId, filter.teamId)
          : undefined,
        filter.workspaceId !== undefined
          ? eq(threads.workspaceId, filter.workspaceId)
          : undefined,
      ),
    );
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
  // Only remove the daily-cap call records when the whole account is going
  // away; otherwise the cap would reset for the member in every other workspace.
  if (options.accountDeletion) {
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
}

/**
 * The background-tidy bookkeeping for the units being removed. Keyed on the same
 * (user, team, workspace) as the memories: a user filter alone covers the whole
 * account, a team filter a whole team, both (with an optional workspace) one
 * member's units. Nothing cascades into `memory_tidy_runs`, so the memory
 * deletes call this.
 */
async function deleteTidyRecords(
  executor: MemoryExecutor,
  filter: { userId?: string; teamId?: string; workspaceId?: string },
): Promise<void> {
  // Without a user or a team filter the delete would have no WHERE and wipe the
  // whole table; a workspace on its own is not enough.
  if (filter.userId === undefined && filter.teamId === undefined) {
    throw new Error(
      "deleteTidyRecords needs a userId or teamId filter; refusing to delete all tidy records",
    );
  }
  await executor
    .delete(memoryTidyRuns)
    .where(
      and(
        filter.userId !== undefined
          ? eq(memoryTidyRuns.userId, filter.userId)
          : undefined,
        filter.teamId !== undefined
          ? eq(memoryTidyRuns.teamId, filter.teamId)
          : undefined,
        filter.workspaceId !== undefined
          ? eq(memoryTidyRuns.workspaceId, filter.workspaceId)
          : undefined,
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
    // The account itself is gone, so the daily-cap call records go too.
    await deleteExtractionRecords(tx, { userId }, { accountDeletion: true });
    await deleteTidyRecords(tx, { userId });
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
    await deleteTidyRecords(tx, { teamId });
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
    await deleteTidyRecords(tx, {
      userId: input.userId,
      teamId: input.teamId,
      workspaceId: input.workspaceId,
    });
    return rows.length;
  });
}
