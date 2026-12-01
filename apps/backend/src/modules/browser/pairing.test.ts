import { createHash } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, expect, test, vi } from "vitest";

// Pairing rules with the database replaced by a recorder, so they run without
// PostgreSQL. `pairing.database.test.ts` covers the same rules for real.
const state = vi.hoisted(() => ({
  pairing: null as null | Record<string, unknown>,
  suspended: false,
  suspensionError: null as Error | null,
  matched: [] as Array<{ id: string }>,
  rows: [] as Array<Record<string, unknown>>,
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
  conditions: [] as unknown[],
  transactions: [] as Array<"committed" | "rolled_back">,
}));

vi.mock("@sourceweft/db", async () => {
  const schema = await import("@sourceweft/db/schema");
  const builder = {
    insert: () => ({
      values: async (value: Record<string, unknown>) => {
        state.inserted.push(value);
      },
    }),
    delete: () => ({
      where: (condition: unknown) => ({
        returning: async () => {
          state.conditions.push(condition);
          const row = state.pairing;
          state.pairing = null;
          return row ? [row] : [];
        },
      }),
    }),
    update: () => ({
      set: (value: Record<string, unknown>) => ({
        where: (condition: unknown) => ({
          returning: async () => {
            state.updated.push(value);
            state.conditions.push(condition);
            return state.matched;
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: (condition: unknown) => ({
          orderBy: async () => {
            state.conditions.push(condition);
            return state.rows;
          },
        }),
      }),
    }),
  };
  return {
    browserDevices: schema.browserDevices,
    browserPairings: schema.browserPairings,
    // `revokeBrowserDevice` now settles the device's calls through `calls.ts`,
    // which reads this table's columns.
    browserInvocations: schema.browserInvocations,
    db: {
      ...builder,
      transaction: async (run: (tx: typeof builder) => Promise<unknown>) => {
        try {
          const result = await run(builder);
          state.transactions.push("committed");
          return result;
        } catch (error) {
          state.transactions.push("rolled_back");
          throw error;
        }
      },
    },
  };
});
vi.mock("../user-suspension/store", () => ({
  isUserSuspended: async () => {
    if (state.suspensionError) throw state.suspensionError;
    return state.suspended;
  },
}));

import {
  claimPairing,
  createPairing,
  listBrowserDevices,
  revokeBrowserDevice,
} from "./pairing";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const verifier = "v".repeat(43);
const rendered = (condition: unknown) =>
  new PgDialect().sqlToQuery(condition as SQL);

beforeEach(() => {
  state.pairing = {
    userId: "owner",
    name: "Work laptop",
    challenge: sha256(verifier),
  };
  state.suspended = false;
  state.suspensionError = null;
  state.matched = [];
  state.rows = [];
  state.inserted = [];
  state.updated = [];
  state.conditions = [];
  state.transactions = [];
});

test("a pairing stores only the code's hash and expires after 120 seconds", async () => {
  const before = Date.now();
  const { code } = await createPairing("owner", {
    challenge: sha256(verifier),
    name: "Work laptop",
  });
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const [row] = state.inserted;
  expect(row).toMatchObject({
    codeHash: sha256(code),
    userId: "owner",
    challenge: sha256(verifier),
    name: "Work laptop",
  });
  expect(Object.values(row!)).not.toContain(code);
  const ttl = (row!.expiresAt as Date).getTime() - before;
  expect(ttl).toBeGreaterThanOrEqual(120_000);
  expect(ttl).toBeLessThan(121_000);
});

test("the right verifier gets a credential for the pairing's user, stored hashed", async () => {
  const device = await claimPairing({ code: "code", verifier });
  expect(device.userId).toBe("owner");
  expect(device.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(state.inserted).toEqual([
    {
      id: device.id,
      userId: "owner",
      name: "Work laptop",
      tokenHash: sha256(device.token),
    },
  ]);
  const query = rendered(state.conditions[0]);
  expect(query.sql).toContain('"code_hash" =');
  expect(query.sql).toContain('"expires_at" >');
  expect(query.params).toContain(sha256("code"));
  expect(query.params).not.toContain("code");
});

const refused = { statusCode: 401, code: "PAIRING_INVALID" };

test("a wrong verifier gets no credential and burns the code", async () => {
  await expect(
    claimPairing({ code: "code", verifier: "w".repeat(43) }),
  ).rejects.toMatchObject(refused);
  // The delete is committed, not rolled back with the refusal.
  expect(state.transactions).toEqual(["committed"]);
  await expect(claimPairing({ code: "code", verifier })).rejects.toMatchObject(
    refused,
  );
  expect(state.inserted).toEqual([]);
});

test("an unknown, expired or used code is refused with 401", async () => {
  state.pairing = null;
  await expect(claimPairing({ code: "code", verifier })).rejects.toMatchObject(
    refused,
  );
  expect(state.inserted).toEqual([]);
});

test("a suspended user cannot claim, and the code is spent", async () => {
  state.suspended = true;
  await expect(claimPairing({ code: "code", verifier })).rejects.toMatchObject(
    refused,
  );
  expect(state.inserted).toEqual([]);
  expect(state.transactions).toEqual(["committed"]);
});

test("a suspension lookup that fails refuses the claim", async () => {
  state.suspensionError = new Error("lookup failed");
  await expect(claimPairing({ code: "code", verifier })).rejects.toThrow(
    "lookup failed",
  );
  expect(state.inserted).toEqual([]);
});

test("revoking is scoped to the owner and clears the connection", async () => {
  state.matched = [{ id: "dev" }];
  await revokeBrowserDevice("owner", "dev");
  expect(state.updated[0]).toMatchObject({ connectionId: null });
  expect(state.updated[0]).toHaveProperty("revokedAt");
  const query = rendered(state.conditions[0]);
  expect(query.sql).toContain('"user_id" =');
  expect(query.params).toEqual(["dev", "owner"]);
});

test("revoking a browser that is not yours is not found", async () => {
  await expect(revokeBrowserDevice("owner", "dev")).rejects.toMatchObject({
    statusCode: 404,
    code: "BROWSER_DEVICE_NOT_FOUND",
  });
});

test("the list holds the user's unrevoked browsers and no credential data", async () => {
  const createdAt = new Date("2026-12-01T00:00:00Z");
  const row = { name: "B", createdAt, tokenHash: "secret", revokedAt: null };
  state.rows = [
    { ...row, id: "live", connectionId: "c", heartbeatAt: new Date() },
    {
      ...row,
      id: "stale",
      connectionId: "c",
      heartbeatAt: new Date(Date.now() - 60_000),
    },
    { ...row, id: "closed", connectionId: null, heartbeatAt: new Date() },
  ];
  expect(await listBrowserDevices("owner")).toEqual([
    { id: "live", name: "B", online: true, createdAt },
    { id: "stale", name: "B", online: false, createdAt },
    { id: "closed", name: "B", online: false, createdAt },
  ]);
  const query = rendered(state.conditions[0]);
  expect(query.sql).toContain('"user_id" =');
  expect(query.sql).toContain('"revoked_at" is null');
  expect(query.params).toEqual(["owner"]);
});
