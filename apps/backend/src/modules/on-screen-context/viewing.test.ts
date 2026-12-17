import { beforeEach, expect, test, vi } from "vitest";
import { ContentError } from "../content/errors";

const mocks = vi.hoisted(() => ({
  getArtifact: vi.fn(),
  getWorkingFileById: vi.fn(),
  requireContentSource: vi.fn(),
  requireContentWorkspace: vi.fn(),
  findChunkLocation: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("../artifacts", () => ({
  contentArtifactsService: { getArtifact: mocks.getArtifact },
}));
vi.mock("../working-files", () => ({
  workingFilesService: { getWorkingFileById: mocks.getWorkingFileById },
  basename: (path: string) => path.slice(path.lastIndexOf("/") + 1),
}));
vi.mock("../sources/guards", () => ({
  requireContentSource: mocks.requireContentSource,
}));
vi.mock("../sources/repository", () => ({
  findChunkLocation: mocks.findChunkLocation,
}));
vi.mock("../workspace/guards", () => ({
  requireContentWorkspace: mocks.requireContentWorkspace,
}));
vi.mock("../../shared/logger", () => ({
  logger: { info: mocks.info, warn: mocks.warn },
}));

import { onScreenFromMessage, resolveViewing } from "./viewing";

const scope = { workspaceId: "ws", userId: "user", threadId: "thread" };

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.requireContentWorkspace.mockResolvedValue({
    id: "ws",
    organizationId: "team",
  });
});

test("no preview open resolves to nothing and logs nothing", async () => {
  expect(await resolveViewing({ ...scope, viewing: undefined })).toBeNull();
  expect(mocks.info).not.toHaveBeenCalled();
});

test("an artifact is described from the database, for the current user", async () => {
  mocks.getArtifact.mockResolvedValue({
    artifact: {
      id: "art",
      title: "Q3 table",
      artifactType: "table",
      status: "ready",
    },
  });
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "artifact", id: "art" },
    }),
  ).toEqual({
    context: { kind: "artifact", id: "art", title: "Q3 table", type: "table" },
    sourceId: null,
  });
  expect(mocks.getArtifact).toHaveBeenCalledWith({
    workspaceId: "ws",
    userId: "user",
    artifactId: "art",
  });
});

test("an artifact that is not ready says so", async () => {
  mocks.getArtifact.mockResolvedValue({
    artifact: {
      id: "art",
      title: "Q3 table",
      artifactType: "table",
      status: "running",
    },
  });
  const resolved = await resolveViewing({
    ...scope,
    viewing: { kind: "artifact", id: "art" },
  });
  expect(resolved?.context.status).toBe("running");
});

test("a long title or heading path is cut to the prompt's title length", async () => {
  mocks.findChunkLocation.mockResolvedValue({
    sourceId: "src",
    chunkNo: 4,
    headingPath: "h".repeat(500),
  });
  mocks.requireContentSource.mockResolvedValue({
    source: {
      id: "src",
      title: `Long\n title ${"t".repeat(500)}`,
      sourceType: "file_upload",
    },
  });
  const citation = await resolveViewing({
    ...scope,
    viewing: { kind: "citation", id: "chunk" },
  });
  expect(citation?.context.title).toBe(`Long title ${"t".repeat(149)}`);
  expect(citation?.context.location).toBe(`chunk 4, ${"h".repeat(160)}`);

  mocks.getArtifact.mockResolvedValue({
    artifact: {
      id: "art",
      title: "a".repeat(500),
      artifactType: "html",
      status: "ready",
    },
  });
  const artifact = await resolveViewing({
    ...scope,
    viewing: { kind: "artifact", id: "art" },
  });
  expect(artifact?.context.title).toBe("a".repeat(160));
});

test("a source carries its own id for this turn's reading scope", async () => {
  mocks.requireContentSource.mockResolvedValue({
    source: { id: "src", title: "Paper", sourceType: "file_upload" },
  });
  expect(
    await resolveViewing({ ...scope, viewing: { kind: "source", id: "src" } }),
  ).toEqual({
    context: { kind: "source", id: "src", title: "Paper", type: "file_upload" },
    sourceId: "src",
  });
});

test("a file is described with the path the file tools use", async () => {
  mocks.getWorkingFileById.mockResolvedValue({
    file: {
      id: "file",
      path: "/files/notes/plan.md",
      mimeType: "text/markdown",
    },
  });
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "workfile", id: "file" },
    }),
  ).toEqual({
    context: {
      kind: "workfile",
      id: "file",
      title: "plan.md",
      type: "text/markdown",
      path: "/files/notes/plan.md",
    },
    sourceId: null,
  });
});

test("a citation is described by its source and the passage's place in it", async () => {
  mocks.findChunkLocation.mockResolvedValue({
    sourceId: "src",
    chunkNo: 4,
    headingPath: "Results > Costs",
  });
  mocks.requireContentSource.mockResolvedValue({
    source: { id: "src", title: "Paper", sourceType: "file_upload" },
  });
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "citation", id: "chunk" },
    }),
  ).toEqual({
    context: {
      kind: "citation",
      id: "chunk",
      title: "Paper",
      type: "file_upload",
      location: "chunk 4, Results > Costs",
    },
    sourceId: "src",
  });
  expect(mocks.findChunkLocation).toHaveBeenCalledWith({
    teamId: "team",
    workspaceId: "ws",
    chunkId: "chunk",
  });
});

test("a preview the person cannot open is dropped, logging only its kind", async () => {
  mocks.requireContentSource.mockRejectedValue(
    new ContentError(404, "SOURCE_NOT_FOUND", "Source not found"),
  );
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "source", id: "secret-id" },
    }),
  ).toBeNull();
  expect(mocks.info).toHaveBeenCalledTimes(1);
  expect(mocks.info.mock.calls[0]?.[1]).toEqual({ kind: "source" });
  expect(mocks.warn).not.toHaveBeenCalled();
});

test("a citation whose passage is gone is dropped", async () => {
  mocks.findChunkLocation.mockResolvedValue(null);
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "citation", id: "external:c1" },
    }),
  ).toBeNull();
  expect(mocks.info.mock.calls[0]?.[1]).toEqual({ kind: "citation" });
});

test("an unexpected failure is a warning, without the query's parameters", async () => {
  mocks.getArtifact.mockRejectedValue(
    new Error("Failed query: select ... params: secret-id", {
      cause: Object.assign(new Error("terminated"), { code: "57P01" }),
    }),
  );
  expect(
    await resolveViewing({
      ...scope,
      viewing: { kind: "artifact", id: "secret-id" },
    }),
  ).toBeNull();
  expect(mocks.info).not.toHaveBeenCalled();
  expect(mocks.warn.mock.calls[0]?.[1]).toEqual({
    kind: "artifact",
    errorName: "Error",
    errorCode: "57P01",
  });
});

test("the stored on-screen facts are read back, and anything else is ignored", () => {
  const onScreen = {
    viewing: { kind: "artifact", id: "art" },
    sidePanel: { version: 1, canRead: ["text"] },
  };
  expect(onScreenFromMessage({ onScreen })).toEqual(onScreen);
  expect(onScreenFromMessage({})).toBeNull();
  expect(onScreenFromMessage(null)).toBeNull();
  expect(
    onScreenFromMessage({ onScreen: { viewing: { kind: "page", id: "x" } } }),
  ).toBeNull();
});
