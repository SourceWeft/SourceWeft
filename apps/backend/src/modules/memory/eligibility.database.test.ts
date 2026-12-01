import { randomUUID } from "node:crypto";
import { threadOriginSchema } from "@sourceweft/contracts/threads";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let evaluate: typeof import("./index").evaluateMemoryEligibility;
let sharingStore: typeof import("../sharing/store");
let settings: typeof import("../user-settings/repository").userSettingsRepository;
const originalUrl = process.env.DATABASE_URL;

let teamId: string;
let workspaceId: string;
let userId: string;
let threadId: string;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_elig");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  evaluate = (await import("./index")).evaluateMemoryEligibility;
  sharingStore = await import("../sharing/store");
  settings = (await import("../user-settings/repository"))
    .userSettingsRepository;
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function createUser() {
  const id = randomUUID();
  await schema.database.query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values ($1, 'Memory test', $2, false, now(), now())`,
    [id, `${id}@example.test`],
  );
  return id;
}

async function createWorkspace() {
  const id = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id,
    organizationId: teamId,
    name: "Memory",
    slug: id,
  });
  await schema.db
    .insert(schema.workspaceMemberships)
    .values({ workspaceId: id, userId, role: "editor", source: "direct" });
  return id;
}

async function createThread(
  values: Partial<typeof import("@sourceweft/db").threads.$inferInsert> = {},
) {
  const id = randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    teamId,
    workspaceId,
    title: "Memory",
    createdBy: userId,
    ...values,
  });
  return id;
}

beforeEach(async () => {
  teamId = randomUUID();
  await schema.database.query(
    'insert into organization (id, name, slug, "createdAt") values ($1, $1, $1, now())',
    [teamId],
  );
  userId = await createUser();
  await schema.database.query(
    `insert into member (id, "organizationId", "userId", role, "createdAt")
    values ($1, $2, $3, 'member', now())`,
    [randomUUID(), teamId, userId],
  );
  workspaceId = await createWorkspace();
  threadId = await createThread();
});

function check(
  overrides: Partial<Parameters<typeof evaluate>[0]> = {},
): ReturnType<typeof evaluate> {
  return evaluate({
    userId,
    workspaceId,
    threadId,
    unattended: false,
    ...overrides,
  });
}

function shareThread(targetId: string, isPublic = true) {
  return sharingStore.createShareLink({
    teamId,
    workspaceId,
    targetType: "thread",
    targetId,
    accessLevel: "viewer",
    isPublic,
    noindex: false,
    expiresAt: null,
    createdBy: userId,
  });
}

const refused = (reason: string) => ({ ok: false, reason });

test("a user's own private chat with every switch on is eligible", async () => {
  await expect(check()).resolves.toEqual({ ok: true });
});

test("an unattended turn is refused", async () => {
  await expect(check({ unattended: true })).resolves.toEqual(
    refused("unattended"),
  );
});

test("sub-agent, scheduled, assistant and child chats are refused", async () => {
  for (const origin of threadOriginSchema.options) {
    if (origin === "user") continue;
    await expect(
      check({ threadId: await createThread({ origin }) }),
    ).resolves.toEqual(refused("thread_origin"));
  }
  await expect(
    check({ threadId: await createThread({ parentThreadId: threadId }) }),
  ).resolves.toEqual(refused("thread_origin"));
});

test("another person's chat, a creator-less chat and a missing chat are refused", async () => {
  const other = await createUser();
  for (const createdBy of [other, null]) {
    await expect(
      check({ threadId: await createThread({ createdBy }) }),
    ).resolves.toEqual(refused("not_owner"));
  }
  await expect(check({ threadId: randomUUID() })).resolves.toEqual(
    refused("not_owner"),
  );
});

test("a chat is not found through a workspace that does not hold it", async () => {
  await expect(
    check({ workspaceId: await createWorkspace() }),
  ).resolves.toEqual(refused("not_owner"));
});

test("workspace-visible and public_link chats are refused", async () => {
  for (const visibility of ["workspace", "public_link"] as const) {
    await expect(
      check({ threadId: await createThread({ visibility }) }),
    ).resolves.toEqual(refused("not_private"));
  }
});

test("sharing a private chat stops memory until the link is revoked", async () => {
  for (const isPublic of [true, false]) {
    await expect(check()).resolves.toEqual({ ok: true });
    await shareThread(threadId, isPublic);
    await expect(check()).resolves.toEqual(refused("shared"));
    await sharingStore.revokeShareLink({
      targetType: "thread",
      targetId: threadId,
    });
    await expect(check()).resolves.toEqual({ ok: true });
  }
});

test("an expired but unrevoked link still counts as shared", async () => {
  await shareThread(threadId);
  await sharingStore.updateShareLink({
    targetType: "thread",
    targetId: threadId,
    expiresAt: new Date(Date.now() - 60_000),
  });
  await expect(check()).resolves.toEqual(refused("shared"));
});

test("the user switch is read from stored settings", async () => {
  await settings.patchAppearance(userId, { memory: { enabled: false } });
  await expect(check()).resolves.toEqual(refused("user_off"));
  await settings.patchAppearance(userId, { memory: { enabled: true } });
  await expect(check()).resolves.toEqual({ ok: true });
});

test("turning automatic extraction off leaves memory applying", async () => {
  await settings.patchAppearance(userId, { memory: { autoExtract: false } });
  await expect(check()).resolves.toEqual({ ok: true });
});

test("the workspace switch refuses", async () => {
  await schema.db
    .update(schema.workspaces)
    .set({ memoryEnabled: false })
    .where(eq(schema.workspaces.id, workspaceId));
  await expect(check()).resolves.toEqual(refused("workspace_off"));
});

test("the thread switch refuses", async () => {
  await schema.db
    .update(schema.threads)
    .set({ memoryEnabled: false })
    .where(eq(schema.threads.id, threadId));
  await expect(check()).resolves.toEqual(refused("thread_off"));
});

test("a creator who has left the organization is refused", async () => {
  await schema.database.query('delete from member where "userId" = $1', [
    userId,
  ]);
  await expect(check()).resolves.toEqual(refused("not_member"));
});
