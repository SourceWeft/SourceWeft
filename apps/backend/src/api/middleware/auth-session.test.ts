import { beforeEach, expect, test, vi } from "vitest";

/**
 * `requireSession` resolves the Better Auth session and then refuses a user who
 * has been suspended (Issue #783): it returns `null` — which every caller turns
 * into a 401 — rather than handing back a live session, and it caches that `null`
 * per request. A failing suspension lookup must throw, never admit. The Better
 * Auth instance and the suspension store are both stubbed so this opens no
 * database connection.
 */

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  isUserSuspended: vi.fn(),
}));

vi.mock("../../modules/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("../../modules/user-suspension/store", () => ({
  isUserSuspended: mocks.isUserSuspended,
}));

import type { Context } from "hono";
import { requireSession } from "./auth-session";

/** A fresh Hono-ish context; `requireSession` only reads `c.req.raw`. */
function ctx(): Context {
  return {
    req: { raw: new Request("http://localhost/v1/anything") },
  } as unknown as Context;
}

const SESSION = {
  session: { id: "s1", userId: "u1", activeOrganizationId: null },
  user: { id: "u1", email: "u@example.test", name: "U" },
};

beforeEach(() => {
  mocks.getSession.mockReset();
  mocks.isUserSuspended.mockReset().mockResolvedValue(false);
});

test("returns the session for a user who is not suspended", async () => {
  mocks.getSession.mockResolvedValue(SESSION);

  const result = await requireSession(ctx());

  expect(result).toEqual(SESSION);
  expect(mocks.isUserSuspended).toHaveBeenCalledWith("u1");
});

test("returns null when the session's user is suspended", async () => {
  mocks.getSession.mockResolvedValue(SESSION);
  mocks.isUserSuspended.mockResolvedValue(true);

  expect(await requireSession(ctx())).toBeNull();
});

test("returns null and never checks suspension when there is no session", async () => {
  mocks.getSession.mockResolvedValue(null);

  expect(await requireSession(ctx())).toBeNull();
  expect(mocks.isUserSuspended).not.toHaveBeenCalled();
});

test("caches the result per request — one lookup even for a suspended user", async () => {
  mocks.getSession.mockResolvedValue(SESSION);
  mocks.isUserSuspended.mockResolvedValue(true);
  const c = ctx();

  expect(await requireSession(c)).toBeNull();
  expect(await requireSession(c)).toBeNull();

  expect(mocks.getSession).toHaveBeenCalledTimes(1);
  expect(mocks.isUserSuspended).toHaveBeenCalledTimes(1);
});

test("throws when the suspension lookup fails and does not cache the failure", async () => {
  mocks.getSession.mockResolvedValue(SESSION);
  mocks.isUserSuspended.mockRejectedValueOnce(new Error("db down"));
  const c = ctx();

  await expect(requireSession(c)).rejects.toThrow("db down");

  // Nothing was cached, so a later healthy lookup resolves normally.
  const result = await requireSession(c);
  expect(result).toEqual(SESSION);
  expect(mocks.getSession).toHaveBeenCalledTimes(2);
});
