/**
 * The rules behind `evaluateMemoryEligibility`, kept free of database imports.
 */
export type MemoryIneligibleReason =
  | "unattended"
  | "thread_origin"
  | "not_owner"
  | "not_private"
  | "shared"
  | "user_off"
  | "workspace_off"
  | "thread_off"
  | "not_member";

export type MemoryEligibility =
  { ok: true } | { ok: false; reason: MemoryIneligibleReason };

export type MemoryEligibilityFacts = {
  /** Null when the workspace holds no thread with that id. */
  thread: {
    origin: string;
    parentThreadId: string | null;
    createdBy: string | null;
    visibility: string;
    memoryEnabled: boolean;
    workspaceMemoryEnabled: boolean;
  } | null;
  hasShareLink: boolean;
  userMemoryEnabled: boolean;
  isMember: boolean;
};

function refuse(reason: MemoryIneligibleReason): MemoryEligibility {
  return { ok: false, reason };
}

/**
 * The checks in order; the first that fails names the reason. `readFacts` is
 * not called for an unattended turn.
 */
export async function decideMemoryEligibility(
  input: { userId: string; unattended: boolean },
  readFacts: () => Promise<MemoryEligibilityFacts>,
): Promise<MemoryEligibility> {
  if (input.unattended) return refuse("unattended");

  const facts = await readFacts();
  const { thread } = facts;
  // A thread that is not there is nobody's: refused as not the caller's own.
  if (!thread) return refuse("not_owner");
  if (thread.origin !== "user" || thread.parentThreadId !== null) {
    return refuse("thread_origin");
  }
  if (thread.createdBy !== input.userId) return refuse("not_owner");
  if (thread.visibility !== "private") return refuse("not_private");
  if (facts.hasShareLink) return refuse("shared");
  if (!facts.userMemoryEnabled) return refuse("user_off");
  if (!thread.workspaceMemoryEnabled) return refuse("workspace_off");
  if (!thread.memoryEnabled) return refuse("thread_off");
  if (!facts.isMember) return refuse("not_member");
  return { ok: true };
}
