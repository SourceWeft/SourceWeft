import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let resolveViewing: typeof import("./viewing").resolveViewing;
const originalDatabaseUrl = process.env.DATABASE_URL;

type Scope = { teamId: string; workspaceId: string };
let mine: Scope;
let other: Scope;
let userId: string;
let colleagueId: string;
let threadId: string;

async function workspace(members: string[]): Promise<Scope> {
  const scope = { teamId: randomUUID(), workspaceId: randomUUID() };
  await schema.db.insert(schema.workspaces).values({
    id: scope.workspaceId,
    organizationId: scope.teamId,
    name: "Viewing",
    slug: scope.workspaceId,
  });
  await schema.db.insert(schema.workspaceMemberships).values(
    members.map((member) => ({
      workspaceId: scope.workspaceId,
      userId: member,
      role: "editor" as const,
      source: "guest" as const,
    })),
  );
  return scope;
}

async function thread(scope: Scope, createdBy: string) {
  const id = randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    ...scope,
    title: "Chat",
    createdBy,
    visibility: "private",
  });
  return id;
}

async function source(scope: Scope, title = "Paper") {
  const id = randomUUID();
  await schema.db
    .insert(schema.sources)
    .values({ id, ...scope, title, status: "indexed" });
  return id;
}

async function artifact(
  scope: Scope,
  overrides: Partial<typeof schema.artifacts.$inferInsert> = {},
) {
  const id = randomUUID();
  await schema.db.insert(schema.artifacts).values({
    id,
    ...scope,
    artifactType: "html",
    status: "pending",
    title: "Q3 page",
    ...overrides,
  });
  return id;
}

async function file(scope: Scope, inThread: string) {
  const id = randomUUID();
  await schema.db.insert(schema.workingFiles).values({
    id,
    ...scope,
    threadId: inThread,
    path: "/files/plan.md",
    mimeType: "text/markdown",
  });
  return id;
}

async function chunk(scope: Scope, sourceId: string) {
  const documentId = randomUUID();
  await schema.db.insert(schema.documents).values({
    id: documentId,
    ...scope,
    sourceId,
    contentText: "Costs fell.",
    status: "ready",
  });
  const id = randomUUID();
  await schema.db.insert(schema.chunks).values({
    id,
    ...scope,
    sourceId,
    documentId,
    chunkNo: 2,
    content: "Costs fell.",
    headingPath: "Results > Costs",
  });
  return id;
}

function look(
  viewing: NonNullable<Parameters<typeof resolveViewing>[0]["viewing"]>,
) {
  return resolveViewing({
    workspaceId: mine.workspaceId,
    userId,
    threadId,
    viewing,
  });
}

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("viewing");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  ({ resolveViewing } = await import("./viewing"));
}, 120_000);

beforeEach(async () => {
  [userId, colleagueId] = [randomUUID(), randomUUID()];
  mine = await workspace([userId, colleagueId]);
  other = await workspace([colleagueId]);
  threadId = await thread(mine, userId);
});

afterAll(async () => {
  if (schema) await schema.database.end();
  await isolated?.close();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});

test("returns each kind of preview as the database has it", async () => {
  const sourceId = await source(mine);
  const chunkId = await chunk(mine, sourceId);
  const artifactId = await artifact(mine);
  const fileId = await file(mine, threadId);

  expect(await look({ kind: "artifact", id: artifactId })).toEqual({
    context: {
      kind: "artifact",
      id: artifactId,
      title: "Q3 page",
      type: "html",
      status: "pending",
    },
    sourceId: null,
  });
  expect(await look({ kind: "source", id: sourceId })).toEqual({
    context: {
      kind: "source",
      id: sourceId,
      title: "Paper",
      type: "manual_upload",
    },
    sourceId,
  });
  expect(await look({ kind: "workfile", id: fileId })).toEqual({
    context: {
      kind: "workfile",
      id: fileId,
      title: "plan.md",
      type: "text/markdown",
      path: "/files/plan.md",
    },
    sourceId: null,
  });
  expect(await look({ kind: "citation", id: chunkId })).toEqual({
    context: {
      kind: "citation",
      id: chunkId,
      title: "Paper",
      type: "manual_upload",
      location: "chunk 2, Results > Costs",
    },
    sourceId,
  });
});

test("returns null for another workspace's artifact", async () => {
  const id = await artifact(other);
  expect(await look({ kind: "artifact", id })).toBeNull();
});

test("returns null for a colleague's private artifact", async () => {
  const id = await artifact(mine, {
    createdBy: colleagueId,
    visibility: "private",
  });
  expect(await look({ kind: "artifact", id })).toBeNull();
});

test("returns null for a source the user cannot read", async () => {
  const id = await source(other);
  expect(await look({ kind: "source", id })).toBeNull();
  // Nor when the workspace itself is not theirs.
  expect(
    await resolveViewing({
      workspaceId: other.workspaceId,
      userId,
      threadId,
      viewing: { kind: "source", id },
    }),
  ).toBeNull();
});

test("returns null for a citation into another workspace's source", async () => {
  const id = await chunk(other, await source(other));
  expect(await look({ kind: "citation", id })).toBeNull();
});

test("returns null for a file of another chat", async () => {
  const id = await file(mine, await thread(mine, colleagueId));
  expect(await look({ kind: "workfile", id })).toBeNull();
});
