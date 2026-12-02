import assert from "node:assert/strict";
import { Hono } from "hono";
import { beforeEach, test, vi } from "vitest";
import { readJson } from "../../../test/hono";

const memory = vi.hoisted(() => ({
  clearMemories: vi.fn(),
  forgetMemory: vi.fn(),
  listMemories: vi.fn(),
  resolveMemoryProfile: vi.fn(),
  restoreMemory: vi.fn(),
  revertMemory: vi.fn(),
  saveMemory: vi.fn(),
  updateMemory: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  getActiveOrganizationId: vi.fn(),
  getSessionUserId: vi.fn(),
  requireSession: vi.fn(),
}));
const workspaces = vi.hoisted(() => ({
  findWorkspaceByIdForMember: vi.fn(),
  findWorkspaceMemoryEnabled: vi.fn(),
  resolveWorkspaceAccessRecord: vi.fn(),
  updateWorkspaceMemoryEnabledRecord: vi.fn(),
}));
const audit = vi.hoisted(() => ({ record: vi.fn() }));
const threadRows = vi.hoisted(() => ({
  findThreadRecord: vi.fn(),
  setThreadMemoryEnabledRecord: vi.fn(),
}));

// Only the stores are faked, so the role guard, the workspace rules and the
// chat creator rule are the real ones.
vi.mock("../../middleware/auth-session", () => auth);
vi.mock("../../../modules/memory", () => memory);
vi.mock("../../../modules/workspace/store", () => workspaces);
vi.mock("../../../modules/team-audit", () => ({ teamAuditService: audit }));
vi.mock("../../../modules/threads/thread/repository", () => threadRows);
vi.mock("../../../modules/threads", async () => ({
  contentThreadService: (
    await vi.importActual<typeof import("../../../modules/threads/service")>(
      "../../../modules/threads/service",
    )
  ).contentThreadService,
}));

import { workspaceRoleGuard } from "../../middleware/workspace-role";
import { ApiError, ApiResponse, toApiError } from "../../response/api-response";
import { registerWorkspaceRoutes } from "../workspace";
import { registerMemoryRoutes } from "./memories";
import { registerThreadRoutes } from "./threads";

/** The guard and the mounts, in the order app.ts wires them. */
function buildApp() {
  const app = new Hono();
  app.use("/v1/workspaces/:workspaceId", workspaceRoleGuard);
  app.use("/v1/workspaces/:workspaceId/*", workspaceRoleGuard);
  const content = new Hono();
  registerMemoryRoutes(content);
  registerThreadRoutes(content);
  app.route("/v1/workspaces/:workspaceId", content);
  registerWorkspaceRoutes(app);
  app.notFound((c) => ApiResponse.error(c, ApiError.notFound()));
  app.onError((error, c) => ApiResponse.error(c, toApiError(error)));
  return app;
}

const app = buildApp();
const BASE = "/v1/workspaces/ws_1";
const ACTOR = { userId: "user_1", teamId: "team_1", workspaceId: "ws_1" };

function send(method: string, path: string, body?: unknown, base = BASE) {
  return app.request(`${base}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
  });
}

const item = {
  id: "m_1",
  scope: "user",
  content: "prefers metric units",
  origin: "manual",
  locked: true,
  sourceThreadId: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
};

function asRole(
  role: "viewer" | "editor" | "workspace_admin" | null,
  extra: { isContainerAdmin?: boolean; source?: "explicit" | "guest" } = {},
) {
  workspaces.resolveWorkspaceAccessRecord.mockResolvedValue({
    workspaceId: "ws_1",
    organizationId: "team_1",
    userId: "user_1",
    organizationRole: "member",
    role,
    source: extra.source ?? "explicit",
    isContainerAdmin: extra.isContainerAdmin ?? false,
  });
  workspaces.findWorkspaceByIdForMember.mockResolvedValue(
    role ? { id: "ws_1", organizationId: "team_1" } : null,
  );
}

function asOutsider() {
  workspaces.resolveWorkspaceAccessRecord.mockResolvedValue(null);
  workspaces.findWorkspaceByIdForMember.mockResolvedValue(null);
}

const thread = {
  id: "th_1",
  createdBy: "user_1",
  visibility: "private",
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.getSessionUserId.mockReturnValue("user_1");
  auth.requireSession.mockResolvedValue({ user: { id: "user_1" } });
  asRole("viewer");
  workspaces.findWorkspaceMemoryEnabled.mockResolvedValue(true);
  workspaces.updateWorkspaceMemoryEnabledRecord.mockResolvedValue(true);
  memory.listMemories.mockResolvedValue({ user: [item], workspace: [] });
  // No `memory-default` profile by default, so auto-extraction is unavailable.
  memory.resolveMemoryProfile.mockResolvedValue(null);
  memory.saveMemory.mockResolvedValue({
    ok: true,
    action: "added",
    memory: item,
  });
  memory.updateMemory.mockResolvedValue({
    ok: true,
    action: "updated",
    memory: item,
  });
  memory.forgetMemory.mockResolvedValue(true);
  memory.restoreMemory.mockResolvedValue({ ok: true });
  memory.revertMemory.mockResolvedValue({ ok: true });
  memory.clearMemories.mockResolvedValue(3);
  threadRows.findThreadRecord.mockResolvedValue(thread);
  threadRows.setThreadMemoryEnabledRecord.mockResolvedValue(true);
});

const EVERY_ROUTE: Array<[string, string, unknown?]> = [
  ["GET", "/memories"],
  ["POST", "/memories", { content: "x", scope: "user" }],
  ["PATCH", "/memories/m_1", { content: "y" }],
  ["DELETE", "/memories"],
  ["DELETE", "/memories/m_1"],
  ["POST", "/memories/m_1/restore"],
  ["POST", "/memories/m_1/revert"],
  ["PUT", "/memory-settings", { enabled: false }],
  ["PUT", "/threads/th_1/memory", { enabled: false }],
];

function assertNothingWritten() {
  for (const [name, mock] of Object.entries(memory)) {
    assert.equal(mock.mock.calls.length, 0, name);
  }
  assert.equal(
    workspaces.updateWorkspaceMemoryEnabledRecord.mock.calls.length,
    0,
  );
  assert.equal(threadRows.setThreadMemoryEnabledRecord.mock.calls.length, 0);
}

test("every route needs a session", async () => {
  auth.requireSession.mockResolvedValue(null);
  for (const [method, path, body] of EVERY_ROUTE) {
    const response = await send(method, path, body);
    assert.equal(response.status, 401, `${method} ${path}`);
  }
  assertNothingWritten();
});

test("somebody outside the workspace gets 404 everywhere", async () => {
  asOutsider();
  for (const [method, path, body] of EVERY_ROUTE) {
    const response = await send(method, path, body);
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.equal((await readJson(response)).code, "WORKSPACE_NOT_FOUND");
  }
  assertNothingWritten();
});

test("a viewer manages their own memories, as themselves", async () => {
  const created = await send("POST", "/memories?userId=victim", {
    content: "  prefers metric units  ",
    scope: "user",
  });
  assert.equal(created.status, 201);
  assert.deepEqual(await readJson(created), { action: "added", memory: item });
  assert.deepEqual(memory.saveMemory.mock.calls[0], [
    ACTOR,
    { content: "prefers metric units", scope: "user", origin: "manual" },
  ]);

  assert.equal(
    (await send("PATCH", "/memories/m_1", { scope: "workspace" })).status,
    200,
  );
  assert.deepEqual(memory.updateMemory.mock.calls[0], [
    ACTOR,
    "m_1",
    { content: undefined, scope: "workspace", origin: "manual" },
  ]);

  assert.equal((await send("DELETE", "/memories/m_1")).status, 200);
  assert.equal((await send("POST", "/memories/m_1/restore")).status, 200);
  assert.equal((await send("POST", "/memories/m_1/revert")).status, 200);
  for (const mock of [memory.forgetMemory, memory.restoreMemory]) {
    assert.deepEqual(mock.mock.calls[0], [ACTOR, "m_1"]);
  }
  // A bodyless revert passes no version id.
  assert.deepEqual(memory.revertMemory.mock.calls[0], [
    ACTOR,
    "m_1",
    undefined,
  ]);

  // A revert body's versionId keys the undo to one exact edit.
  await send("POST", "/memories/m_1/revert", { versionId: "ver_9" });
  assert.deepEqual(memory.revertMemory.mock.calls[1], [ACTOR, "m_1", "ver_9"]);

  const cleared = await send("DELETE", "/memories");
  assert.deepEqual(await readJson(cleared), { deleted: 3 });
  assert.deepEqual(memory.clearMemories.mock.calls[0], [ACTOR]);
});

test("a guest, who has content access, has their own memories too", async () => {
  asRole("viewer", { source: "guest" });
  assert.equal((await send("GET", "/memories")).status, 200);
  assert.equal(
    (await send("POST", "/memories", { content: "x", scope: "user" })).status,
    201,
  );
});

test("a repeated save answers 200", async () => {
  memory.saveMemory.mockResolvedValue({
    ok: true,
    action: "unchanged",
    memory: item,
  });
  const response = await send("POST", "/memories", {
    content: "x",
    scope: "user",
  });
  assert.equal(response.status, 200);
});

test("the list carries both scopes and the switches", async () => {
  workspaces.findWorkspaceMemoryEnabled.mockResolvedValue(false);
  const response = await send("GET", "/memories");
  assert.deepEqual(await readJson(response), {
    user: [item],
    workspace: [],
    workspaceEnabled: false,
    autoExtractAvailable: false,
  });
});

test("autoExtractAvailable is true once a ready memory profile resolves", async () => {
  memory.resolveMemoryProfile.mockResolvedValue({
    profileAlias: "memory-default",
    modelAlias: "memory-default",
  });
  const response = await send("GET", "/memories");
  assert.equal((await readJson(response)).autoExtractAvailable, true);
});

test("a profile readiness failure reports unavailable instead of failing the list", async () => {
  memory.resolveMemoryProfile.mockRejectedValue(
    new Error("gateway config read failed"),
  );
  const response = await send("GET", "/memories");
  assert.equal(response.status, 200);
  const body = await readJson(response);
  assert.equal(body.autoExtractAvailable, false);
  assert.deepEqual(body.user, [item]);
});

test("a personal memory is listed from another workspace too", async () => {
  workspaces.findWorkspaceByIdForMember.mockResolvedValue({
    id: "ws_2",
    organizationId: "team_2",
  });
  const response = await send(
    "GET",
    "/memories",
    undefined,
    "/v1/workspaces/ws_2",
  );
  assert.deepEqual((await readJson(response)).user, [item]);
  assert.deepEqual(memory.listMemories.mock.calls[0]![0], {
    userId: "user_1",
    teamId: "team_2",
    workspaceId: "ws_2",
  });
});

test("bad bodies answer 400 and reach no service", async () => {
  const bad: Array<[string, string, unknown]> = [
    ["POST", "/memories", { content: "", scope: "user" }],
    ["POST", "/memories", { content: "   ", scope: "user" }],
    ["POST", "/memories", { content: "x", scope: "team" }],
    ["POST", "/memories", { content: "x", scope: "user", userId: "victim" }],
    ["POST", "/memories", "not json"],
    ["PATCH", "/memories/m_1", {}],
    ["PATCH", "/memories/m_1", { content: "  " }],
    ["PATCH", "/memories/m_1", { scope: "team" }],
    ["PUT", "/threads/th_1/memory", { enabled: "yes" }],
  ];
  for (const [method, path, body] of bad) {
    const response = await send(method, path, body);
    assert.equal(
      response.status,
      400,
      `${method} ${path} ${JSON.stringify(body)}`,
    );
  }
  asRole("workspace_admin");
  assert.equal((await send("PUT", "/memory-settings", {})).status, 400);
  assertNothingWritten();
});

test("write refusals map to their statuses", async () => {
  for (const [code, status] of [
    ["LIMIT", 409],
    ["LOCKED", 409],
    ["SENSITIVE", 400],
    ["TOO_LONG", 400],
    ["EMPTY", 400],
    ["NOT_FOUND", 404],
  ] as const) {
    memory.saveMemory.mockResolvedValue({ ok: false, code });
    memory.updateMemory.mockResolvedValue({ ok: false, code });
    for (const response of [
      await send("POST", "/memories", { content: "x", scope: "user" }),
      await send("PATCH", "/memories/m_1", { content: "x" }),
    ]) {
      assert.equal(response.status, status, code);
      assert.equal((await readJson(response)).code, `MEMORY_${code}`);
    }
  }
});

test("deleting, restoring and reverting report what went wrong", async () => {
  memory.forgetMemory.mockResolvedValue(false);
  memory.restoreMemory.mockResolvedValue({ ok: false, code: "LIMIT" });
  memory.revertMemory.mockResolvedValue({ ok: false, code: "NOT_FOUND" });
  assert.equal((await send("DELETE", "/memories/m_other")).status, 404);
  assert.equal((await send("POST", "/memories/m_1/restore")).status, 409);
  assert.equal((await send("POST", "/memories/m_1/revert")).status, 404);
  // A guarded revert whose version has been superseded is a 409 conflict.
  memory.revertMemory.mockResolvedValue({ ok: false, code: "STALE" });
  const stale = await send("POST", "/memories/m_1/revert", {
    versionId: "ver_old",
  });
  assert.equal(stale.status, 409);
  assert.equal((await readJson(stale)).code, "MEMORY_STALE");
});

test("only a container admin changes the workspace switch, with an audit record", async () => {
  for (const role of ["viewer", "editor"] as const) {
    asRole(role);
    const refused = await send("PUT", "/memory-settings", { enabled: false });
    assert.equal(refused.status, 403, role);
  }
  assert.equal(
    workspaces.updateWorkspaceMemoryEnabledRecord.mock.calls.length,
    0,
  );
  assert.equal(audit.record.mock.calls.length, 0);

  // An organization admin with only read-level content standing, or none.
  for (const role of ["viewer", null, "workspace_admin"] as const) {
    asRole(role, { isContainerAdmin: role !== "workspace_admin" });
    const response = await send("PUT", "/memory-settings", { enabled: false });
    assert.equal(response.status, 200, String(role));
    assert.deepEqual(await readJson(response), { enabled: false });
  }
  assert.deepEqual(
    workspaces.updateWorkspaceMemoryEnabledRecord.mock.calls[0]![0],
    { workspaceId: "ws_1", enabled: false },
  );
  assert.deepEqual(audit.record.mock.calls[0]![0], {
    teamId: "team_1",
    actorUserId: "user_1",
    action: "workspace.memory_settings_changed",
    targetType: "workspace",
    targetId: "ws_1",
    metadata: { enabled: false },
  });
});

test("a viewer who created a chat flips its memory switch", async () => {
  const response = await send("PUT", "/threads/th_1/memory", {
    enabled: false,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), {
    threadId: "th_1",
    enabled: false,
  });
  assert.deepEqual(threadRows.setThreadMemoryEnabledRecord.mock.calls[0]![0], {
    threadId: "th_1",
    teamId: "team_1",
    workspaceId: "ws_1",
    creatorUserId: "user_1",
    enabled: false,
  });
});

test("nobody but the creator flips a chat's switch, admins included", async () => {
  asRole("workspace_admin", { isContainerAdmin: true });
  for (const createdBy of ["user_2", null]) {
    threadRows.findThreadRecord.mockResolvedValue({
      ...thread,
      createdBy,
      visibility: "workspace",
    });
    const response = await send("PUT", "/threads/th_1/memory", {
      enabled: false,
    });
    assert.equal(response.status, 403, String(createdBy));
  }
  // A chat the caller cannot see does not admit to existing.
  threadRows.findThreadRecord.mockResolvedValue({
    ...thread,
    createdBy: "user_2",
  });
  assert.equal(
    (await send("PUT", "/threads/th_1/memory", { enabled: false })).status,
    404,
  );
  assert.equal(threadRows.setThreadMemoryEnabledRecord.mock.calls.length, 0);
});
