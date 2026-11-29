import { describe, expect, test, vi } from "vitest";
import { APIError } from "better-auth/api";
import {
  assertSessionCreationAllowed,
  type SessionSuspensionGateDeps,
} from "./session-suspension-gate";
import { ACCOUNT_SUSPENDED_CODE } from "../user-suspension/store";

/**
 * The `session.create.before` gate (Issue #783). These prove the deadlock-safety
 * property the SSO database tests enforce without needing PostgreSQL: while a
 * better-auth transaction is active (SSO sign-in, holding the provider row
 * lock), the gate must NOT perform a pooled suspension lookup — a second
 * connection there deadlocks the pool. Outside a transaction it must refuse a
 * suspended account, and a failing lookup must refuse, never admit.
 */
describe("assertSessionCreationAllowed", () => {
  const deps = (
    store: { isTransactionActive?: boolean } | undefined,
    isSuspended: SessionSuspensionGateDeps["isSuspended"],
  ): SessionSuspensionGateDeps => ({
    currentAdapterStore: async () => store,
    isSuspended,
  });

  test("defers while a transaction is active: it takes NO suspension lookup (no second pooled connection)", async () => {
    const isSuspended = vi.fn(async () => true);
    await expect(
      assertSessionCreationAllowed("u1", deps({ isTransactionActive: true }, isSuspended)),
    ).resolves.toBeUndefined();
    // The property under test: the gate never reached the pool while the lock
    // (transaction) connection was held.
    expect(isSuspended).not.toHaveBeenCalled();
  });

  test("refuses a suspended account when no transaction is active", async () => {
    const isSuspended = vi.fn(async () => true);
    const error = await assertSessionCreationAllowed(
      "u1",
      deps({ isTransactionActive: false }, isSuspended),
    ).catch((e) => e);
    expect(error).toBeInstanceOf(APIError);
    expect((error as APIError).body?.code).toBe(ACCOUNT_SUSPENDED_CODE);
    expect(isSuspended).toHaveBeenCalledTimes(1);
  });

  test("refuses a suspended account when there is no adapter store at all", async () => {
    const isSuspended = vi.fn(async () => true);
    const error = await assertSessionCreationAllowed(
      "u1",
      deps(undefined, isSuspended),
    ).catch((e) => e);
    expect(error).toBeInstanceOf(APIError);
    expect((error as APIError).body?.code).toBe(ACCOUNT_SUSPENDED_CODE);
  });

  test("allows a non-suspended account outside a transaction", async () => {
    const isSuspended = vi.fn(async () => false);
    await expect(
      assertSessionCreationAllowed("u1", deps({ isTransactionActive: false }, isSuspended)),
    ).resolves.toBeUndefined();
    expect(isSuspended).toHaveBeenCalledTimes(1);
  });

  test("a failing lookup refuses the sign-in (never admits)", async () => {
    const boom = new Error("db down");
    const isSuspended = vi.fn(async () => {
      throw boom;
    });
    await expect(
      assertSessionCreationAllowed("u1", deps({ isTransactionActive: false }, isSuspended)),
    ).rejects.toBe(boom);
  });
});
