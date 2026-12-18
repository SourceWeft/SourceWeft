import { beforeEach, expect, test, vi } from "vitest";
import { Hono } from "hono";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  createThreadRecord: vi.fn(),
}));

vi.mock("../../../modules/auth", () => ({
  auth: {},
  getSession: async () => null,
}));
vi.mock("../../middleware/auth-session", () => ({
  requireSession: mocks.session,
  getSessionUserId: (session: { user: { id: string } }) => session.user.id,
}));
// Stubbed so this unit test never opens a database connection (Issue #783).
vi.mock("../../../modules/user-suspension/store", () => ({
  isUserSuspended: async () => false,
}));
vi.mock("../../../modules/devices/availability", () => ({
  requireLocalConversationReady: async () => undefined,
}));
vi.mock("../../../modules/workspace/guards", () => ({
  requireContentWorkspace: async () => ({ id: "ws-1", organizationId: "org" }),
}));
vi.mock("../../../modules/threads/thread/repository", async (original) => ({
  ...(await original<
    typeof import("../../../modules/threads/thread/repository")
  >()),
  createThreadRecord: mocks.createThreadRecord,
}));
vi.mock("../../../modules/threads/durable/repository", async (original) => ({
  ...(await original<
    typeof import("../../../modules/threads/durable/repository")
  >()),
  findChatThreadRunByIdempotencyKey: async () => null,
}));
vi.mock("../../../modules/threads/model-settings", async (original) => ({
  ...(await original<
    typeof import("../../../modules/threads/model-settings")
  >()),
  pruneUnavailableThreadModelAliases: async (settings: unknown) => settings,
  validateThreadModelSettings: async () => undefined,
  resolveThreadModelSettingsSnapshots: async (settings: unknown) => settings,
}));

import { SOURCEWEFT_WEB_RUN_IDEMPOTENCY_PREFIX } from "@sourceweft/contracts";
import {
  contentThreadStreamService,
  durableChatRunService,
} from "../../../modules/threads";
import { ApiResponse, toApiError } from "../../response/api-response";
import { registerThreadRoutes } from "./threads";

const app = new Hono();
const routes = new Hono();
registerThreadRoutes(routes);
app.route("/v1/workspaces/:workspaceId", routes);
app.onError((error, c) => ApiResponse.error(c, toApiError(error)));

const onScreen = {
  viewing: { kind: "source", id: "source-1" },
  sidePanel: { version: 1, canRead: ["text"] },
};
const run = {
  id: "run-1",
  idempotencyKey: "key",
  status: "queued",
  mode: "send",
  userId: "user-1",
  userMessageId: null,
  assistantMessageId: null,
};

function post(path: string, body: Record<string, unknown>) {
  return app.request(`/v1/workspaces/ws-1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "what is this?", onScreen, ...body }),
  });
}

function durableKey() {
  return `${SOURCEWEFT_WEB_RUN_IDEMPOTENCY_PREFIX}${crypto.randomUUID()}`;
}

beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({
    user: { id: "user-1" },
    session: { id: "session-1" },
  });
  mocks.createThreadRecord.mockReset().mockResolvedValue({
    id: "thread-1",
    executionTarget: { kind: "cloud" },
  });
});

test("the first message of a new chat stores what is on screen in the run request", async () => {
  const create = vi
    .spyOn(durableChatRunService, "getOrCreateRun")
    .mockResolvedValue({ run, created: true } as never);

  const response = await post("/threads/start-turn", {
    idempotencyKey: durableKey(),
  });

  expect(response.status).toBe(201);
  expect(create.mock.calls[0]?.[0].request).toMatchObject({ onScreen });
});

test.each(["send", "edit", "refresh"] as const)(
  "a durable %s stores what is on screen in the run request",
  async (mode) => {
    vi.spyOn(durableChatRunService, "findRun").mockResolvedValue(null as never);
    vi.spyOn(durableChatRunService, "getRunResult").mockResolvedValue(
      {} as never,
    );
    const create = vi
      .spyOn(durableChatRunService, "getOrCreateRun")
      .mockResolvedValue({ run, created: true } as never);

    const response = await post("/threads/thread-1/stream", {
      mode,
      stream: false,
      idempotencyKey: durableKey(),
    });

    expect(response.status).toBe(200);
    expect(create.mock.calls[0]?.[0].request).toMatchObject({ onScreen });
  },
);

test.each([
  ["send", "streamThread", "streamThreadEvents"],
  ["edit", "editThread", "editThreadEvents"],
  ["refresh", "refreshThread", "refreshThreadEvents"],
] as const)(
  "a direct %s passes on what is on screen",
  async (mode, complete, events) => {
    const completed = vi
      .spyOn(contentThreadStreamService, complete)
      .mockResolvedValue({} as never);
    const streamed = vi
      .spyOn(contentThreadStreamService, events)
      .mockImplementation(async function* () {} as never);

    await post("/threads/thread-1/stream", { mode, stream: false });
    await post("/threads/thread-1/stream", { mode });

    expect(completed.mock.calls[0]?.[0]).toMatchObject({ onScreen });
    expect(streamed.mock.calls[0]?.[0]).toMatchObject({ onScreen });
  },
);
