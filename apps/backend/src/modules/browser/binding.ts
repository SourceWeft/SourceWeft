import type { ThreadOrigin } from "@sourceweft/contracts";
import type { ThreadBrowserBinding } from "@sourceweft/contracts/browser";
import { and, eq, isNull } from "drizzle-orm";
import {
  browserDevices,
  db,
  threadBrowserBindings,
  threads,
} from "@sourceweft/db";
import { ApiError } from "../../api/response/api-response";
import { findActiveShareByTarget } from "../sharing/store";
import { isHostOwnedThreadOrigin } from "../threads/thread/host-owned";
import { isBrowserDeviceOnline } from "./pairing";

/**
 * The browser a chat is bound to (Issue #810). A browser is chosen per chat by
 * its creator, and only the creator ever learns which one — `getThreadBrowser`
 * returns null for anyone else, so a member who can merely see a shared chat
 * cannot tell (nor change) which of the creator's browsers it drives.
 *
 * Binding is refused on anything the browser tools must never run against, with
 * a reason the web can show:
 * - a chat the caller did not create;
 * - a chat that is not private to the caller alone (workspace-visible, or one
 *   with an active share link), so page content a bound browser returns can
 *   never be served to another person — a shared chat keeps its `private`
 *   visibility, so the share is a row in the shares table, not a visibility
 *   value, and must be checked the way memory eligibility does;
 * - a sub-agent conversation (its turns run `root_only`-free, unattended-style);
 * - a scheduled-task conversation (its turns run unattended, with no creator
 *   present to answer a site-permission prompt);
 * - a host-owned conversation (the workspace assistant's Router/ticket threads);
 * - a device that is not the caller's own, live (non-revoked) browser.
 */

type BindableThread = {
  id: string;
  createdBy: string | null;
  visibility: "private" | "workspace" | "public_link";
  parentThreadId: string | null;
  origin: ThreadOrigin;
};

async function loadThread(threadId: string): Promise<BindableThread> {
  const [thread] = await db
    .select({
      id: threads.id,
      createdBy: threads.createdBy,
      visibility: threads.visibility,
      parentThreadId: threads.parentThreadId,
      origin: threads.origin,
    })
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  if (!thread) {
    throw new ApiError(404, "BROWSER_THREAD_NOT_FOUND", "Chat not found.");
  }
  return thread;
}

/** Fail-closed: a non-creator may neither read nor change the binding. */
function assertCreator(thread: BindableThread, userId: string): void {
  if (thread.createdBy !== userId) {
    throw new ApiError(
      403,
      "BROWSER_BINDING_FORBIDDEN",
      "Only the chat's creator can choose its browser.",
    );
  }
}

/**
 * Choose a browser for a chat, or clear it with `deviceId: null`. Clearing only
 * needs the caller to be the creator; choosing additionally requires a private,
 * top-level, non host-owned chat and a live device the caller owns.
 */
export async function setThreadBrowser(
  userId: string,
  threadId: string,
  deviceId: string | null,
): Promise<void> {
  const thread = await loadThread(threadId);
  assertCreator(thread, userId);

  if (deviceId === null) {
    await db
      .delete(threadBrowserBindings)
      .where(
        and(
          eq(threadBrowserBindings.threadId, threadId),
          eq(threadBrowserBindings.userId, userId),
        ),
      );
    return;
  }

  if (thread.visibility !== "private") {
    throw new ApiError(
      409,
      "BROWSER_BINDING_NOT_PRIVATE",
      "A browser can only be used in a chat that is private to you.",
    );
  }
  // A share link keeps the thread's `private` visibility but opens its content
  // to anyone with the link, so refuse it the same way (any unrevoked link
  // counts, like memory eligibility).
  const shareLink = await findActiveShareByTarget({
    targetType: "thread",
    targetId: threadId,
  });
  if (shareLink) {
    throw new ApiError(
      409,
      "BROWSER_BINDING_SHARED",
      "A browser cannot be used in a chat that has a share link.",
    );
  }
  if (thread.parentThreadId !== null) {
    throw new ApiError(
      409,
      "BROWSER_BINDING_SUBAGENT",
      "A browser cannot be chosen for a sub-agent conversation.",
    );
  }
  if (thread.origin === "scheduled") {
    throw new ApiError(
      409,
      "BROWSER_BINDING_SCHEDULED",
      "A browser cannot be chosen for a scheduled-task conversation, which runs unattended.",
    );
  }
  if (isHostOwnedThreadOrigin(thread.origin)) {
    throw new ApiError(
      409,
      "BROWSER_BINDING_HOST_OWNED",
      "This conversation is run by the workspace assistant and cannot use a browser.",
    );
  }

  const [device] = await db
    .select({ id: browserDevices.id })
    .from(browserDevices)
    .where(
      and(
        eq(browserDevices.id, deviceId),
        eq(browserDevices.userId, userId),
        isNull(browserDevices.revokedAt),
      ),
    )
    .limit(1);
  if (!device) {
    throw new ApiError(404, "BROWSER_DEVICE_NOT_FOUND", "Browser not found.");
  }

  await db
    .insert(threadBrowserBindings)
    .values({ threadId, deviceId, userId })
    .onConflictDoUpdate({
      target: threadBrowserBindings.threadId,
      set: { deviceId, userId },
    });
}

/**
 * The browser a chat is bound to, as its creator sees it, or null when there is
 * no binding, the caller is not the creator who set it, or the bound device has
 * been revoked. A revoked device makes the binding moot, so it reads as none.
 */
export async function getThreadBrowser(
  userId: string,
  threadId: string,
): Promise<ThreadBrowserBinding | null> {
  const [row] = await db
    .select({
      deviceId: browserDevices.id,
      name: browserDevices.name,
      connectionId: browserDevices.connectionId,
      heartbeatAt: browserDevices.heartbeatAt,
    })
    .from(threadBrowserBindings)
    .innerJoin(
      browserDevices,
      eq(threadBrowserBindings.deviceId, browserDevices.id),
    )
    .where(
      and(
        eq(threadBrowserBindings.threadId, threadId),
        eq(threadBrowserBindings.userId, userId),
        isNull(browserDevices.revokedAt),
      ),
    )
    .limit(1);
  if (!row) {
    return null;
  }
  return {
    deviceId: row.deviceId,
    name: row.name,
    online: isBrowserDeviceOnline(row),
  };
}
