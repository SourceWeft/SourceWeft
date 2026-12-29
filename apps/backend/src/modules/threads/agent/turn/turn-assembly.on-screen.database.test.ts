import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../../test/isolated-database";
import { createPreparedThreadTurn } from "../../../../test/prepared-turn";
import { createBrowserTurn } from "../../../../test/browser-turn";
import type { ToolCollection } from "./turn-assembly";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
const originalDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("on_screen_path");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  await isolated?.close();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});

test("the open source's path in the prompt is one the file tools can read, though it is not selected", async () => {
  const { buildRuntimePromptContext } = await import("./turn-assembly");
  const { DatabaseKnowledgeBackend } = await import("../database-fs-backend");
  const { AgentCitationRegistry } = await import("../citation-registry");
  const scope = { teamId: randomUUID(), workspaceId: randomUUID() };
  await schema.db.insert(schema.workspaces).values({
    id: scope.workspaceId,
    organizationId: scope.teamId,
    name: "On screen",
    slug: scope.workspaceId,
  });
  const [folder, selected, open] = [randomUUID(), randomUUID(), randomUUID()];
  await schema.db.insert(schema.sources).values([
    {
      id: folder,
      ...scope,
      title: "Papers",
      sourceType: "directory",
      status: "indexed",
    },
    { id: selected, ...scope, title: "Selected paper", status: "indexed" },
    {
      id: open,
      ...scope,
      title: "Open paper",
      parentSourceId: folder,
      status: "indexed",
    },
  ]);
  const documentId = randomUUID();
  await schema.db.insert(schema.documents).values({
    id: documentId,
    ...scope,
    sourceId: open,
    contentText: "Costs fell.",
    status: "ready",
  });
  await schema.db.insert(schema.chunks).values({
    id: randomUUID(),
    ...scope,
    sourceId: open,
    documentId,
    chunkNo: 0,
    content: "Costs fell.",
  });

  const prepared = createPreparedThreadTurn({
    workspace: { id: scope.workspaceId, organizationId: scope.teamId },
    sourceIds: [selected, open],
    sourceScope: { effectiveSourceIds: [selected] },
    onScreen: {
      viewing: {
        context: { kind: "source", id: open, title: "Open paper" },
        sourceId: open,
      },
      sidePanel: null,
    },
  });
  const { runtimePrompt } = await buildRuntimePromptContext({
    prepared,
    toolCollection: {
      skillTools: [],
      webTools: [],
      artifactTools: [],
      mcpTools: [],
      promptProviders: [],
    } as unknown as ToolCollection,
    sandboxRuntime: null,
    browserTurn: createBrowserTurn(),
  });
  const path = /Open in preview: .* path="([^"]+)"/.exec(runtimePrompt)?.[1];
  expect(path).toMatch(/^\/kb\/Papers\//);

  const backend = new DatabaseKnowledgeBackend({
    ...scope,
    sourceIds: prepared.sourceIds,
    citationRegistry: new AgentCitationRegistry(),
  });
  const read = await backend.read(path!);
  expect(JSON.stringify(read)).toContain("Costs fell.");
});
