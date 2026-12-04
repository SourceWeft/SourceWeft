import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let schema: typeof import("@sourceweft/db");
let binding: typeof import("./binding");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const original = process.env.DATABASE_URL;

let teamId: string;
let workspaceId: string;
let creatorId: string;
let otherId: string;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("browser_binding");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  binding = await import("./binding");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (original === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original;
});

beforeEach(async () => {
  teamId = randomUUID();
  workspaceId = randomUUID();
  creatorId = randomUUID();
  otherId = randomUUID();
  await schema.database.query(
    'insert into organization (id, name, slug, "createdAt") values ($1,$1,$1,now())',
    [teamId],
  );
  for (const actor of [creatorId, otherId]) {
    await schema.database.query(
      'insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1,$1,$2,true,now(),now())',
      [actor, `${actor}@example.test`],
    );
  }
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Browser binding",
    slug: workspaceId,
  });
});

async function makeThread(overrides: {
  visibility?: "private" | "workspace" | "public_link";
  createdBy?: string;
  parentThreadId?: string | null;
  origin?:
    | "user"
    | "assistant_router"
    | "assistant_ticket"
    | "scheduled"
    | "subagent";
}): Promise<string> {
  const id = randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    teamId,
    workspaceId,
    title: "Thread",
    visibility: overrides.visibility ?? "private",
    createdBy: overrides.createdBy ?? creatorId,
    parentThreadId: overrides.parentThreadId ?? null,
    origin: overrides.origin ?? "user",
  });
  return id;
}

async function makeDevice(
  userId: string,
  opts: { revoked?: boolean; online?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  await schema.db.insert(schema.browserDevices).values({
    id,
    userId,
    name: "Work laptop",
    tokenHash: randomUUID(),
    connectionId: opts.online ? "conn-1" : null,
    heartbeatAt: opts.online ? new Date() : null,
    revokedAt: opts.revoked ? new Date() : null,
  });
  return id;
}

async function makeThreadShare(
  threadId: string,
  opts: { revoked?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  await schema.db.insert(schema.shareLinks).values({
    id,
    teamId,
    workspaceId,
    targetType: "thread",
    targetId: threadId,
    token: randomUUID(),
    isPublic: true,
    createdBy: creatorId,
    revokedAt: opts.revoked ? new Date() : null,
  });
  return id;
}

const bindingRow = (threadId: string) =>
  schema.db
    .select()
    .from(schema.threadBrowserBindings)
    .where(eq(schema.threadBrowserBindings.threadId, threadId));

test("the creator binds a live browser to a private top-level chat and reads it back", async () => {
  const threadId = await makeThread({});
  const deviceId = await makeDevice(creatorId, { online: true });

  await binding.setThreadBrowser(creatorId, threadId, deviceId);

  const got = await binding.getThreadBrowser(creatorId, threadId);
  assert.deepEqual(got, { deviceId, name: "Work laptop", online: true });
  const [stored] = await bindingRow(threadId);
  assert.equal(stored!.deviceId, deviceId);
  assert.equal(stored!.userId, creatorId);
});

test("a non-creator can neither set nor see the binding", async () => {
  const threadId = await makeThread({});
  const creatorDevice = await makeDevice(creatorId);
  const otherDevice = await makeDevice(otherId);
  await binding.setThreadBrowser(creatorId, threadId, creatorDevice);

  await assert.rejects(
    binding.setThreadBrowser(otherId, threadId, otherDevice),
    { statusCode: 403, code: "BROWSER_BINDING_FORBIDDEN" },
  );
  // getThreadBrowser hides the creator's choice from everyone else.
  assert.equal(await binding.getThreadBrowser(otherId, threadId), null);
});

test("a workspace- or public-link-visible chat is refused with a reason", async () => {
  const deviceId = await makeDevice(creatorId);
  const workspaceThread = await makeThread({ visibility: "workspace" });
  await assert.rejects(
    binding.setThreadBrowser(creatorId, workspaceThread, deviceId),
    (error: { statusCode: number; code: string; message: string }) => {
      assert.equal(error.statusCode, 409);
      assert.equal(error.code, "BROWSER_BINDING_NOT_PRIVATE");
      assert.ok(error.message.length > 0);
      return true;
    },
  );
  const publicThread = await makeThread({ visibility: "public_link" });
  await assert.rejects(
    binding.setThreadBrowser(creatorId, publicThread, deviceId),
    { statusCode: 409, code: "BROWSER_BINDING_NOT_PRIVATE" },
  );
});

// I1: a real chat share is a row in share_links; the thread keeps its `private`
// visibility, so the visibility check alone misses it.
test("a private chat with an active share link is refused", async () => {
  const deviceId = await makeDevice(creatorId);
  const threadId = await makeThread({ visibility: "private" });
  await makeThreadShare(threadId);
  await assert.rejects(
    binding.setThreadBrowser(creatorId, threadId, deviceId),
    (error: { statusCode: number; code: string; message: string }) => {
      assert.equal(error.statusCode, 409);
      assert.equal(error.code, "BROWSER_BINDING_SHARED");
      assert.ok(error.message.length > 0);
      return true;
    },
  );
});

test("a revoked share link does not block binding", async () => {
  const deviceId = await makeDevice(creatorId, { online: true });
  const threadId = await makeThread({ visibility: "private" });
  await makeThreadShare(threadId, { revoked: true });
  await binding.setThreadBrowser(creatorId, threadId, deviceId);
  const got = await binding.getThreadBrowser(creatorId, threadId);
  assert.equal(got?.deviceId, deviceId);
});

test("a sub-agent conversation is refused", async () => {
  const parentId = await makeThread({});
  const subThread = await makeThread({ parentThreadId: parentId });
  const deviceId = await makeDevice(creatorId);
  await assert.rejects(
    binding.setThreadBrowser(creatorId, subThread, deviceId),
    { statusCode: 409, code: "BROWSER_BINDING_SUBAGENT" },
  );
});

test("a host-owned conversation is refused", async () => {
  const deviceId = await makeDevice(creatorId);
  for (const origin of ["assistant_router", "assistant_ticket"] as const) {
    const threadId = await makeThread({ origin });
    await assert.rejects(
      binding.setThreadBrowser(creatorId, threadId, deviceId),
      { statusCode: 409, code: "BROWSER_BINDING_HOST_OWNED" },
    );
  }
});

test("a scheduled-task conversation is refused", async () => {
  const deviceId = await makeDevice(creatorId);
  const threadId = await makeThread({ origin: "scheduled" });
  await assert.rejects(
    binding.setThreadBrowser(creatorId, threadId, deviceId),
    { statusCode: 409, code: "BROWSER_BINDING_SCHEDULED" },
  );
});

test("a device that is not the caller's own live browser is refused", async () => {
  const threadId = await makeThread({});
  const othersDevice = await makeDevice(otherId);
  await assert.rejects(
    binding.setThreadBrowser(creatorId, threadId, othersDevice),
    { statusCode: 404, code: "BROWSER_DEVICE_NOT_FOUND" },
  );
  const revoked = await makeDevice(creatorId, { revoked: true });
  await assert.rejects(binding.setThreadBrowser(creatorId, threadId, revoked), {
    statusCode: 404,
    code: "BROWSER_DEVICE_NOT_FOUND",
  });
  const missing = randomUUID();
  await assert.rejects(binding.setThreadBrowser(creatorId, threadId, missing), {
    statusCode: 404,
    code: "BROWSER_DEVICE_NOT_FOUND",
  });
});

test("binding to a revoked device later reads back as none", async () => {
  const threadId = await makeThread({});
  const deviceId = await makeDevice(creatorId, { online: true });
  await binding.setThreadBrowser(creatorId, threadId, deviceId);
  await schema.db
    .update(schema.browserDevices)
    .set({ revokedAt: new Date(), connectionId: null })
    .where(eq(schema.browserDevices.id, deviceId));
  assert.equal(await binding.getThreadBrowser(creatorId, threadId), null);
});

test("clearing removes the binding and is creator-only", async () => {
  const threadId = await makeThread({});
  const deviceId = await makeDevice(creatorId);
  await binding.setThreadBrowser(creatorId, threadId, deviceId);
  assert.equal((await bindingRow(threadId)).length, 1);

  await assert.rejects(binding.setThreadBrowser(otherId, threadId, null), {
    statusCode: 403,
    code: "BROWSER_BINDING_FORBIDDEN",
  });
  assert.equal((await bindingRow(threadId)).length, 1);

  await binding.setThreadBrowser(creatorId, threadId, null);
  assert.equal((await bindingRow(threadId)).length, 0);
  assert.equal(await binding.getThreadBrowser(creatorId, threadId), null);
});

test("re-binding replaces the device for the chat", async () => {
  const threadId = await makeThread({});
  const first = await makeDevice(creatorId);
  const second = await makeDevice(creatorId, { online: true });
  await binding.setThreadBrowser(creatorId, threadId, first);
  await binding.setThreadBrowser(creatorId, threadId, second);
  assert.equal((await bindingRow(threadId)).length, 1);
  const got = await binding.getThreadBrowser(creatorId, threadId);
  assert.equal(got?.deviceId, second);
  assert.equal(got?.online, true);
});

test("a missing chat is refused", async () => {
  const deviceId = await makeDevice(creatorId);
  await assert.rejects(
    binding.setThreadBrowser(creatorId, randomUUID(), deviceId),
    { statusCode: 404, code: "BROWSER_THREAD_NOT_FOUND" },
  );
});
