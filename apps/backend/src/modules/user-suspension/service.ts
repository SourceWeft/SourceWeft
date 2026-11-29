import { liftSuspensionRecord, suspensionRecord } from "./store";
import { revokeUserAccess } from "./revoke";

/**
 * Suspend and restore a user (Issue #783). Suspension is two steps with a
 * deliberate order: record first so the next access check already blocks the
 * user, then revoke the access that is already open. If revocation throws the
 * user stays suspended and the caller (the endpoint) surfaces a 500; a retry
 * re-runs revocation, which is idempotent.
 */

export async function suspendUser(input: {
  actorUserId: string;
  targetUserId: string;
  reason: string;
}): Promise<void> {
  await suspensionRecord(input);
  await revokeUserAccess(input.targetUserId);
}

export async function unsuspendUser(input: {
  actorUserId: string;
  targetUserId: string;
  reason?: string;
}): Promise<void> {
  // A blank reason (whitespace only) is no reason: store null, not "".
  const reason = input.reason?.trim();
  await liftSuspensionRecord({
    actorUserId: input.actorUserId,
    targetUserId: input.targetUserId,
    reason: reason ? reason : undefined,
  });
}
