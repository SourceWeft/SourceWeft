import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, test, vi } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
const hooks = vi.hoisted(() => ({
  beforeUpload: null as null | (() => Promise<void>),
}));
vi.mock("../sources/storage", async (original) => {
  const fake = (
    await import("../../test/fake-content-storage")
  ).fakeContentStorage(store);
  return {
    ...(await original<typeof import("../sources/storage")>()),
    ...fake,
    uploadArtifactObject: async (
      input: Parameters<typeof fake.uploadArtifactObject>[0],
    ) => {
      await hooks.beforeUpload?.();
      return fake.uploadArtifactObject(input);
    },
  };
});
const enqueue = vi.hoisted(() => vi.fn());
vi.mock("../content/queue", async (original) => ({
  ...(await original<typeof import("../content/queue")>()),
  enqueueThreadChatRunJob: enqueue,
}));

let schema: typeof import("@sourceweft/db");
let messagesRepo: typeof import("../threads/message-repository");
let runsRepo: typeof import("../threads/durable/repository");
let captures: typeof import("./captures");
let durableRunner: typeof import("../threads/durable/runner");
let threadService: typeof import("../threads/service");
let runService: typeof import("../threads/durable/service");
let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
const originalDatabaseUrl = process.env.DATABASE_URL;
let teamId: string;
let workspaceId: string;
let threadId: string;
let owner: string;
let member: string;
let assistantMessageId: string;

const PAGE_REQUEST = {
  type: "current_page_request",
  schemaVersion: 1,
  id: "page:int_1:call-page",
  toolCallId: "call-page",
  interruptId: "int_1",
  want: "text",
  reason: "to summarize it",
};
const PAGES = [
  {
    url: "https://example.com/a",
    title: "A",
    text: "page text",
    kind: "page" as const,
    truncated: false,
  },
];

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("page_captures");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  messagesRepo = await import("../threads/message-repository");
  runsRepo = await import("../threads/durable/repository");
  captures = await import("./captures");
  durableRunner = await import("../threads/durable/runner");
  threadService = await import("../threads/service");
  runService = await import("../threads/durable/service");
}, 120_000);

beforeEach(async () => {
  store.objects.clear();
  hooks.beforeUpload = null;
  enqueue.mockReset();
  enqueue.mockImplementation(async (payload: { runId: string }) => ({
    id: `job-${payload.runId}`,
  }));
  [teamId, workspaceId, threadId, owner, member] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Captures",
    slug: workspaceId,
  });
  await schema.db.insert(schema.workspaceMemberships).values([
    { workspaceId, userId: owner, role: "editor", source: "guest" },
    { workspaceId, userId: member, role: "editor", source: "guest" },
  ]);
  await schema.db.insert(schema.threads).values({
    id: threadId,
    workspaceId,
    teamId,
    title: "Captures",
    createdBy: owner,
    visibility: "workspace",
  });
  const user = await messagesRepo.createMessageRecord({
    teamId,
    workspaceId,
    threadId,
    role: "user",
    content: "summarize the page",
    createdBy: owner,
    metadata: {},
  });
  // Listed in creation order: the answer comes after the question.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const assistant = await messagesRepo.createMessageRecord({
    teamId,
    workspaceId,
    threadId,
    role: "assistant",
    content: "",
    createdBy: null,
    metadata: {
      userMessageId: user.id,
      finishReason: "current_page_requested",
      toolCalls: [
        {
          id: "call-page",
          tool: "read_current_page",
          input: { want: "text", reason: "to summarize it" },
          output: PAGE_REQUEST,
          status: "approval_requested",
          latencyMs: 0,
          error: null,
          sequence: 1,
        },
      ],
    },
  });
  assistantMessageId = assistant.id;
});

afterEach(async () => {
  await schema.db
    .delete(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId));
});

afterAll(async () => {
  if (schema) await schema.database.end();
  await isolated?.close();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});

const upload = (userId = owner, toolCallId = "call-page") =>
  captures.uploadCaptureForWaitingCall({
    workspaceId,
    threadId,
    userId,
    toolCallId,
    pages: PAGES,
  });

test("the chat's own person uploads what was read for the waiting call", async () => {
  const { captureId } = await upload();
  const loaded = await captures.loadCapture({
    workspaceId,
    threadId,
    userId: owner,
    toolCallId: "call-page",
    captureId,
    maxBytes: 1_000_000,
  });
  assert.deepEqual(JSON.parse(loaded!.body.toString()), PAGES);
});

test("another user cannot upload or load a capture", async () => {
  await assert.rejects(upload(member), { statusCode: 404 });
  await assert.rejects(upload(randomUUID()), (error: { statusCode?: number }) =>
    [403, 404].includes(error.statusCode ?? 0),
  );
  const { captureId } = await upload();
  assert.equal(
    await captures.loadCapture({
      workspaceId,
      threadId,
      userId: member,
      toolCallId: "call-page",
      captureId,
      maxBytes: 1_000_000,
    }),
    null,
  );
});

test("an upload for a call that is not waiting gets 409", async () => {
  // A call this turn never made.
  await assert.rejects(upload(owner, "call-other"), { statusCode: 409 });
  // A turn that was ended.
  await messagesRepo.updateMessageMetadataRecord({
    teamId,
    workspaceId,
    threadId,
    messageId: assistantMessageId,
    metadata: {
      finishReason: "current_page_requested",
      isCancelled: true,
      toolCalls: [
        {
          id: "call-page",
          tool: "read_current_page",
          output: {
            type: "current_page_result",
            status: "declined",
            pages: [],
          },
          status: "completed",
        },
      ],
    },
  });
  await assert.rejects(upload(), { statusCode: 409 });
  assert.equal(store.objects.size, 0);
});

test("a second upload for the call while one waits gets 409 and keeps the first", async () => {
  const { captureId } = await upload();
  await assert.rejects(upload(), {
    statusCode: 409,
    code: "CURRENT_PAGE_NOT_WAITING",
  });
  assert.equal(store.objects.size, 1);
  const loaded = await captures.loadCapture({
    workspaceId,
    threadId,
    userId: owner,
    toolCallId: "call-page",
    captureId,
    maxBytes: 1_000_000,
  });
  assert.deepEqual(JSON.parse(loaded!.body.toString()), PAGES);
});

test("an upload while a run is active on the chat gets 409", async () => {
  const run = await runsRepo.createChatThreadRun({
    teamId,
    workspaceId,
    threadId,
    userId: owner,
    idempotencyKey: randomUUID(),
    mode: "resume",
    requestJson: {
      mode: "resume",
      workspaceId,
      threadId,
      userId: owner,
      assistantMessageId,
      toolApprovalResume: { decisions: [] },
    },
  });
  assert.ok(run);
  await assert.rejects(upload(), { statusCode: 409 });
});

test("pausing does not delete them", async () => {
  await upload();
  const run = { workspaceId, threadId, teamId, id: "run-1" } as never;
  await durableRunner.testExports.releaseRunResources(run, "paused");
  await durableRunner.testExports.releaseRunResources(run, "skipped");
  assert.equal(store.objects.size, 1);
});

test("captures are gone after the run ends and after the chat is deleted", async () => {
  await upload();
  await durableRunner.testExports.releaseRunResources(
    { workspaceId, threadId, teamId, id: "run-1" } as never,
    "ended",
  );
  assert.equal(store.objects.size, 0);

  await upload();
  assert.equal(store.objects.size, 1);
  await threadService.contentThreadService.deleteThread({
    workspaceId,
    threadId,
    userId: owner,
  });
  assert.equal(store.objects.size, 0);
});

test("an upload that arrives after the turn stopped waiting is not kept", async () => {
  // The turn ends (End, or its run finished) while the upload is in flight.
  hooks.beforeUpload = async () => {
    hooks.beforeUpload = null;
    await messagesRepo.updateMessageMetadataRecord({
      teamId,
      workspaceId,
      threadId,
      messageId: assistantMessageId,
      metadata: {
        isCancelled: true,
        toolCalls: [
          {
            id: "call-page",
            tool: "read_current_page",
            output: {
              type: "current_page_result",
              status: "declined",
              pages: [],
            },
            status: "completed",
          },
        ],
      },
    });
  };
  await assert.rejects(upload(), { statusCode: 409 });
  assert.equal(store.objects.size, 0);
});

test("run request records hold no page text", async () => {
  const SENTINEL = "SENTINEL_run_request_page_text";
  const { captureId } = await captures.uploadCaptureForWaitingCall({
    workspaceId,
    threadId,
    userId: owner,
    toolCallId: "call-page",
    pages: [{ ...PAGES[0]!, text: `Top: ${SENTINEL}` }],
  });
  const { run } = await runService.durableChatRunService.getOrCreateRun({
    workspaceId,
    threadId,
    userId: owner,
    idempotencyKey: randomUUID(),
    mode: "resume",
    request: {
      workspaceId,
      threadId,
      userId: owner,
      assistantMessageId,
      toolApprovalResume: {
        decisions: [],
        currentPage: { status: "ok", captureId, interruptId: "int_1" },
      },
    },
  });
  const [row] = await schema.db
    .select()
    .from(schema.chatThreadRuns)
    .where(eq(schema.chatThreadRuns.id, run.id));
  assert.ok(row);
  const stored = JSON.stringify(row.requestJson);
  assert.ok(stored.includes(captureId), "the run request names the capture");
  assert.ok(!stored.includes(SENTINEL), "the run request holds no page text");
  assert.ok(!JSON.stringify(row).includes(SENTINEL));
});

test("a run request keeps the page title only while the page read could be bound", async () => {
  const TITLE = "SENTINEL_page_title_Bank";
  const send = async () => {
    const { run } = await runService.durableChatRunService.getOrCreateRun({
      workspaceId,
      threadId,
      userId: owner,
      idempotencyKey: randomUUID(),
      mode: "send",
      request: {
        workspaceId,
        threadId,
        userId: owner,
        content: "what is this?",
        onScreen: {
          sidePanel: { version: 1, canRead: ["text"], page: { title: TITLE } },
        },
      },
    });
    const [row] = await schema.db
      .select()
      .from(schema.chatThreadRuns)
      .where(eq(schema.chatThreadRuns.id, run.id));
    await schema.db
      .delete(schema.chatThreadRuns)
      .where(eq(schema.chatThreadRuns.id, run.id));
    return row!.requestJson as {
      onScreen?: { sidePanel?: Record<string, unknown> };
    };
  };

  // The creator's private chat: the agent may be told the title.
  await schema.db
    .update(schema.threads)
    .set({ visibility: "private" })
    .where(eq(schema.threads.id, threadId));
  assert.deepEqual((await send()).onScreen?.sidePanel?.page, { title: TITLE });

  // A workspace-visible chat never binds the tool: the title is not stored.
  await schema.db
    .update(schema.threads)
    .set({ visibility: "workspace" })
    .where(eq(schema.threads.id, threadId));
  const stored = await send();
  assert.deepEqual(stored.onScreen?.sidePanel, {
    version: 1,
    canRead: ["text"],
  });
  assert.ok(!JSON.stringify(stored).includes(TITLE));
});
