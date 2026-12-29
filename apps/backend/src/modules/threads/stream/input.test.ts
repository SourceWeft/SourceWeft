import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { MessageRecord } from "../../content/types";
import {
  resolveEditThreadStreamInput,
  resolveRefreshThreadStreamInput,
  resolveResumeThreadStreamInput,
  testExports,
} from "./input";

const workspace = {
  id: "workspace-1",
  organizationId: "team-1",
};

const thread = {
  id: "thread-1",
  teamId: "team-1",
  workspaceId: "workspace-1",
  title: "Thread",
  modelSettings: {},
  chatPreferences: {
    thinking: { mode: "auto", effort: "medium" },
    webAccess: true,
    composerOptions: {},
  },
  sourceCount: 0,
  createdBy: "user-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const mocks = vi.hoisted(() => ({
  listMessageRecordsByThread: vi.fn(),
}));

vi.mock("../../workspace/guards", () => ({
  requireContentWorkspace: vi.fn(async () => workspace),
}));

vi.mock("../thread/repository", () => ({
  findThreadRecord: vi.fn(async () => thread),
}));

vi.mock("../message-repository", () => ({
  listMessageRecordsByThread: mocks.listMessageRecordsByThread,
}));

vi.mock("../../skills/selection", () => ({
  normalizeSkillIds: (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [],
}));

function message(
  role: MessageRecord["role"],
  overrides: Partial<MessageRecord> = {},
): MessageRecord {
  return {
    id: overrides.id ?? `${role}-message-1`,
    teamId: "team-1",
    workspaceId: "workspace-1",
    threadId: "thread-1",
    parentMessageId: overrides.parentMessageId ?? null,
    role,
    content: overrides.content ?? role,
    createdBy: role === "user" ? "user-1" : null,
    model: null,
    creditsConsumed: null,
    contentJson: overrides.contentJson ?? {},
    metadata: overrides.metadata ?? {},
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function snapshotTools() {
  return {
    version: 1,
    tools: {
      skillIds: ["snapshot-skill"],
      web_search: { enabled: true },
      web_fetch: { enabled: true },
    },
  };
}

function setThreadMessages(messages: MessageRecord[]) {
  mocks.listMessageRecordsByThread.mockResolvedValue(messages);
}

beforeEach(() => {
  mocks.listMessageRecordsByThread.mockReset();
});

test("refresh uses current request tools before the original turn snapshot", async () => {
  setThreadMessages([
    message("user", {
      id: "user-1",
      metadata: { options: snapshotTools() },
    }),
    message("assistant", { id: "assistant-1" }),
  ]);

  const input = await resolveRefreshThreadStreamInput({
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    tools: {
      skillIds: ["request-skill"],
      web_search: { enabled: false },
      web_fetch: { enabled: false },
    },
  });

  assert.deepEqual(input.tools, {
    skillIds: ["request-skill"],
    web_search: { enabled: false },
    web_fetch: { enabled: false },
  });
});

test("refresh forwards request image and vision profile overrides", async () => {
  setThreadMessages([
    message("user", { id: "user-1" }),
    message("assistant", { id: "assistant-1" }),
  ]);

  const input = await resolveRefreshThreadStreamInput({
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    image: { profileAlias: "global-image-profile" },
    imageProfileAlias: "legacy-image-profile",
    vision: { profileAlias: "global-vision-profile" },
    visionProfileAlias: "legacy-vision-profile",
  });

  assert.deepEqual(input.image, { profileAlias: "global-image-profile" });
  assert.equal(input.imageProfileAlias, "legacy-image-profile");
  assert.deepEqual(input.vision, { profileAlias: "global-vision-profile" });
  assert.equal(input.visionProfileAlias, "legacy-vision-profile");
});

test("resume restores the original turn options snapshot", async () => {
  setThreadMessages([
    message("user", {
      id: "user-1",
      metadata: { options: snapshotTools() },
    }),
    message("assistant", {
      id: "assistant-1",
      metadata: {
        userMessageId: "user-1",
        agentCheckpoint: {
          resume: {
            threadId: "agent-thread-1",
            checkpointId: "checkpoint-1",
          },
        },
      },
    }),
  ]);

  const input = await resolveResumeThreadStreamInput({
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
    tools: {
      skillIds: ["request-skill"],
      web_search: { enabled: false },
      web_fetch: { enabled: false },
    },
  });

  assert.deepEqual(input.tools, {
    skillIds: ["snapshot-skill"],
    web_search: { enabled: true },
    web_fetch: { enabled: true },
  });
});

const ORIGINAL_ON_SCREEN = {
  viewing: { kind: "artifact" as const, id: "artifact-original" },
  sidePanel: { version: 1 as const, canRead: ["text" as const] },
};
const REQUEST_ON_SCREEN = {
  viewing: { kind: "source" as const, id: "source-request" },
  sidePanel: { version: 1 as const, canRead: [] },
};

function setOnScreenTurn(
  onScreen: unknown = ORIGINAL_ON_SCREEN,
  assistantMetadata: Record<string, unknown> = {
    userMessageId: "user-1",
    agentCheckpoint: {
      resume: { threadId: "agent-thread-1", checkpointId: "checkpoint-1" },
    },
  },
) {
  setThreadMessages([
    message("user", {
      id: "user-1",
      metadata: onScreen ? { onScreen } : {},
    }),
    message("assistant", { id: "assistant-1", metadata: assistantMetadata }),
  ]);
}

const ON_SCREEN_SCOPE = {
  workspaceId: "workspace-1",
  threadId: "thread-1",
  userId: "user-1",
};

test("resume keeps the original on-screen facts", async () => {
  setOnScreenTurn();
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
    onScreen: REQUEST_ON_SCREEN,
  });
  assert.deepEqual(input.onScreen, ORIGINAL_ON_SCREEN);
});

test("resume ignores a request's on-screen facts when the original had none", async () => {
  setOnScreenTurn(null);
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
    onScreen: REQUEST_ON_SCREEN,
  });
  assert.equal(input.onScreen, undefined);
});

const CHECKPOINT_METADATA = {
  userMessageId: "user-1",
  agentCheckpoint: {
    resume: { threadId: "agent-thread-1", checkpointId: "checkpoint-1" },
  },
};

test("resume takes the on-screen facts this generation used, not the question's", async () => {
  // A refresh from another side panel replaced what the question was sent with.
  const REFRESHED = {
    viewing: ORIGINAL_ON_SCREEN.viewing,
    sidePanel: {
      version: 1 as const,
      canRead: ["text" as const, "tabs" as const],
    },
  };
  setOnScreenTurn(ORIGINAL_ON_SCREEN, {
    ...CHECKPOINT_METADATA,
    onScreen: REFRESHED,
  });
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
  });
  assert.deepEqual(input.onScreen, REFRESHED);
});

test("a resume by another member does not restore the sender's preview", async () => {
  setOnScreenTurn(ORIGINAL_ON_SCREEN, {
    ...CHECKPOINT_METADATA,
    onScreen: ORIGINAL_ON_SCREEN,
  });
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    userId: "user-2",
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
  });
  assert.deepEqual(input.onScreen, { sidePanel: ORIGINAL_ON_SCREEN.sidePanel });
});

const TITLED_ON_SCREEN = {
  viewing: ORIGINAL_ON_SCREEN.viewing,
  sidePanel: {
    version: 1 as const,
    canRead: ["text" as const],
    page: { title: "Sender's private page" },
  },
};

test("a resume by another member does not replay the sender's page title", async () => {
  for (const assistantOnScreen of [TITLED_ON_SCREEN, undefined]) {
    // Recorded on the generation, or only on the question (older messages).
    setOnScreenTurn(TITLED_ON_SCREEN, {
      ...CHECKPOINT_METADATA,
      ...(assistantOnScreen ? { onScreen: assistantOnScreen } : {}),
    });
    const input = await resolveResumeThreadStreamInput({
      ...ON_SCREEN_SCOPE,
      userId: "user-2",
      assistantMessageId: "assistant-1",
      toolApprovalResume: { decisions: [] },
    });
    assert.deepEqual(input.onScreen, {
      sidePanel: { version: 1, canRead: ["text"] },
    });
    assert.ok(
      !JSON.stringify(input.onScreen).includes("Sender's private page"),
    );
  }
});

test("a resume by the sender keeps the page title", async () => {
  setOnScreenTurn(TITLED_ON_SCREEN, {
    ...CHECKPOINT_METADATA,
    onScreen: TITLED_ON_SCREEN,
  });
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
  });
  assert.deepEqual(input.onScreen, TITLED_ON_SCREEN);
});

test("after another member refreshed, the sender's resume does not get that member's title", async () => {
  // The generation's own record was written by a refresh whose runner is not
  // stored; only the question's own title is known to be the sender's.
  const REFRESHED_BY_OTHER = {
    sidePanel: {
      version: 1 as const,
      canRead: ["text" as const],
      page: { title: "Other member's page" },
    },
  };
  for (const question of [TITLED_ON_SCREEN, ORIGINAL_ON_SCREEN]) {
    setOnScreenTurn(question, {
      ...CHECKPOINT_METADATA,
      onScreen: REFRESHED_BY_OTHER,
    });
    const input = await resolveResumeThreadStreamInput({
      ...ON_SCREEN_SCOPE,
      assistantMessageId: "assistant-1",
      toolApprovalResume: { decisions: [] },
    });
    assert.deepEqual(input.onScreen, {
      sidePanel: { version: 1, canRead: ["text"] },
    });
  }
});

test("a refresh by another member sends their own side panel, never the sender's title", async () => {
  setOnScreenTurn(TITLED_ON_SCREEN);
  const theirs = await resolveRefreshThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    userId: "user-2",
    onScreen: { sidePanel: { version: 1, canRead: ["text"] } },
  });
  assert.deepEqual(theirs.onScreen, {
    sidePanel: { version: 1, canRead: ["text"] },
  });
  assert.ok(!JSON.stringify(theirs.onScreen).includes("Sender's private page"));
});

test("resume carries the page-read binding recorded on the paused generation", async () => {
  setOnScreenTurn(ORIGINAL_ON_SCREEN, {
    ...CHECKPOINT_METADATA,
    onScreen: ORIGINAL_ON_SCREEN,
    currentPageRead: { bound: true, wants: ["text"] },
  });
  const input = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: {
      decisions: [],
      currentPage: { status: "ok", captureId: "cap-1" },
    },
  });
  assert.deepEqual(input.recordedPageRead, { bound: true, wants: ["text"] });
  assert.deepEqual(input.toolApprovalResume, {
    decisions: [],
    currentPage: { status: "ok", captureId: "cap-1" },
  });

  setOnScreenTurn(ORIGINAL_ON_SCREEN, CHECKPOINT_METADATA);
  const unrecorded = await resolveResumeThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    assistantMessageId: "assistant-1",
    toolApprovalResume: { decisions: [] },
  });
  assert.equal(unrecorded.recordedPageRead, null);
});

test("a refresh keeps the original preview and takes the side panel from the request", async () => {
  setOnScreenTurn();
  const input = await resolveRefreshThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    onScreen: REQUEST_ON_SCREEN,
  });
  assert.deepEqual(input.onScreen, {
    viewing: ORIGINAL_ON_SCREEN.viewing,
    sidePanel: REQUEST_ON_SCREEN.sidePanel,
  });
});

test("a refresh outside the panel drops the side panel facts", async () => {
  setOnScreenTurn();
  const input = await resolveRefreshThreadStreamInput(ON_SCREEN_SCOPE);
  assert.deepEqual(input.onScreen, { viewing: ORIGINAL_ON_SCREEN.viewing });
});

test("a refresh by another member leaves out the preview they did not open", async () => {
  setOnScreenTurn();
  const outside = await resolveRefreshThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    userId: "user-2",
  });
  assert.equal(outside.onScreen, undefined);

  setOnScreenTurn();
  const inPanel = await resolveRefreshThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    userId: "user-2",
    onScreen: REQUEST_ON_SCREEN,
  });
  assert.deepEqual(inPanel.onScreen, {
    sidePanel: REQUEST_ON_SCREEN.sidePanel,
  });
});

test("edit uses the new request's on-screen facts, and none when it sends none", async () => {
  setOnScreenTurn();
  const sent = await resolveEditThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    content: "edited",
    onScreen: REQUEST_ON_SCREEN,
  });
  assert.deepEqual(sent.onScreen, REQUEST_ON_SCREEN);

  const absent = await resolveEditThreadStreamInput({
    ...ON_SCREEN_SCOPE,
    content: "edited",
  });
  assert.equal(absent.onScreen, undefined);
});

test("edit keeps request skillIds when request tools are present", async () => {
  setThreadMessages([
    message("user", {
      id: "user-1",
      metadata: { options: snapshotTools(), skillIds: ["legacy-skill"] },
    }),
    message("assistant", {
      id: "assistant-1",
      metadata: {
        userMessageId: "user-1",
        agentCheckpoint: {
          final: {
            threadId: "agent-thread-1",
            checkpointId: "checkpoint-1",
          },
        },
      },
    }),
  ]);

  const input = await resolveEditThreadStreamInput({
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    content: "edited",
    tools: {
      skillIds: ["request-skill"],
      web_search: { enabled: false },
      web_fetch: { enabled: false },
    },
  });

  assert.deepEqual(input.tools, {
    skillIds: ["request-skill"],
    web_search: { enabled: false },
    web_fetch: { enabled: false },
  });
});

test("sandbox resume merge keeps explicit current action and ignores stale prior actions", () => {
  const resume = testExports.mergeToolApprovalResumeActions({
    priorConnectorActions: [],
    priorSandboxActions: [
      {
        toolName: "execute",
        toolCallId: "call-old",
        requestJson: { command: "npm test" },
        hitlInterruptId: "interrupt-old",
        sourceUserMessageId: "user-old",
        sourceAssistantMessageId: "assistant-old",
      },
    ],
    resume: {
      decisions: [{ type: "approve" }],
      sourceweft: {
        confirmationId: "confirmation-current",
        hitlInterruptId: "interrupt-current",
        sourceUserMessageId: "user-current",
        sourceAssistantMessageId: "assistant-current",
        sandboxActions: [
          {
            toolName: "execute",
            toolCallId: "call-current",
            requestJson: { command: "pnpm test" },
            confirmationId: "confirmation-current",
            hitlInterruptId: "interrupt-current",
            sourceUserMessageId: "user-current",
            sourceAssistantMessageId: "assistant-current",
          },
        ],
      },
    },
  });

  assert.deepEqual(resume.sourceweft?.sandboxActions, [
    {
      toolName: "execute",
      toolCallId: "call-current",
      requestJson: { command: "pnpm test" },
      confirmationId: "confirmation-current",
      hitlInterruptId: "interrupt-current",
      sourceUserMessageId: "user-current",
      sourceAssistantMessageId: "assistant-current",
    },
  ]);
});

test("sandbox resume merge only uses legacy prior action when it matches current resume identity", () => {
  const matched = testExports.mergeToolApprovalResumeActions({
    priorConnectorActions: [],
    priorSandboxActions: [
      {
        toolName: "execute",
        toolCallId: "call-approved",
        requestJson: { command: "npm test" },
        hitlInterruptId: "interrupt-1",
        sourceUserMessageId: "user-1",
        sourceAssistantMessageId: "assistant-1",
      },
      {
        toolName: "execute",
        toolCallId: "call-stale",
        requestJson: { command: "npm test" },
        hitlInterruptId: "interrupt-stale",
        sourceUserMessageId: "user-stale",
        sourceAssistantMessageId: "assistant-stale",
      },
    ],
    resume: {
      decisions: [{ type: "approve" }],
      sourceweft: {
        hitlInterruptId: "interrupt-1",
        sourceUserMessageId: "user-1",
        sourceAssistantMessageId: "assistant-1",
      },
    },
  });

  assert.deepEqual(matched.sourceweft?.sandboxActions, [
    {
      toolName: "execute",
      toolCallId: "call-approved",
      requestJson: { command: "npm test" },
      hitlInterruptId: "interrupt-1",
      sourceUserMessageId: "user-1",
      sourceAssistantMessageId: "assistant-1",
    },
  ]);

  const unmatched = testExports.mergeToolApprovalResumeActions({
    priorConnectorActions: [],
    priorSandboxActions: matched.sourceweft?.sandboxActions ?? [],
    resume: {
      decisions: [{ type: "approve" }],
      sourceweft: {
        hitlInterruptId: "interrupt-2",
        sourceUserMessageId: "user-2",
        sourceAssistantMessageId: "assistant-2",
      },
    },
  });

  assert.equal(unmatched.sourceweft?.sandboxActions, undefined);
});

test("approved sandbox actions extracted from assistant metadata include source identity", () => {
  const actions = testExports.extractApprovedSandboxActionsFromMessage({
    id: "assistant-1",
    metadata: {
      userMessageId: "user-1",
      toolCalls: [
        {
          id: "trace-1",
          tool: "execute",
          approvalState: "approved",
          input: { command: "npm test" },
          output: {
            type: "tool_confirmation_request",
            id: "confirmation-1",
            status: "approved",
            action: { toolName: "execute" },
            preview: { requestJson: { command: "npm test" } },
            execution: {
              sourceweft: {
                hitlInterruptId: "interrupt-1",
                toolCallId: "call-execute",
              },
            },
          },
        },
      ],
    },
  });

  assert.deepEqual(actions, [
    {
      toolName: "execute",
      toolCallId: "call-execute",
      requestJson: { command: "npm test" },
      confirmationId: "confirmation-1",
      hitlInterruptId: "interrupt-1",
      sourceUserMessageId: "user-1",
      sourceAssistantMessageId: "assistant-1",
    },
  ]);
});

test("extractApprovedMcpActionsFromMessage reconstructs approved MCP refs by action run id and args", () => {
  const actions = testExports.extractApprovedMcpActionsFromMessage({
    metadata: {
      toolCalls: [
        // A non-approved MCP confirmation is ignored.
        {
          id: "trace-pending",
          tool: "mcp__github__create_issue",
          output: {
            type: "tool_confirmation_request",
            status: "proposed",
            execution: {
              executor: { kind: "mcp_action_run", actionRunId: "x" },
            },
          },
        },
        // The approved one is reconstructed. The LangChain tool name comes off
        // the HITL sourceweft metadata, not the lossy action.toolName.
        {
          id: "trace-approved",
          tool: "mcp__github__create_issue",
          output: {
            type: "tool_confirmation_request",
            id: "approval-1",
            status: "approved",
            action: { toolName: "create_issue" },
            preview: { requestJson: { title: "Ship MCP" } },
            execution: {
              executor: { kind: "mcp_action_run", actionRunId: "mcp_action_1" },
              sourceweft: { toolName: "mcp__github__create_issue" },
            },
          },
        },
      ],
    },
  });

  assert.deepEqual(actions, [
    {
      actionRunId: "mcp_action_1",
      toolName: "mcp__github__create_issue",
      requestJson: { title: "Ship MCP" },
    },
  ]);
});

test("mergeToolApprovalResumeActions surfaces reconstructed MCP refs on the resume", () => {
  const resume = testExports.mergeToolApprovalResumeActions({
    priorConnectorActions: [],
    priorMcpActions: [
      {
        actionRunId: "mcp_action_1",
        toolName: "mcp__github__create_issue",
        requestJson: { title: "Ship MCP" },
      },
    ],
    priorSandboxActions: [],
    resume: { decisions: [{ type: "approve" }] },
  });

  assert.deepEqual(resume.sourceweft?.mcpActions, [
    {
      actionRunId: "mcp_action_1",
      toolName: "mcp__github__create_issue",
      requestJson: { title: "Ship MCP" },
    },
  ]);
});

test("an answer to a question that was ended is refused", async () => {
  setThreadMessages([
    message("user", { id: "user-1" }),
    message("assistant", {
      id: "assistant-1",
      metadata: {
        userMessageId: "user-1",
        isCancelled: true,
        errorCode: "CLIENT_CANCELLED",
      },
    }),
  ]);

  await assert.rejects(
    resolveResumeThreadStreamInput({
      workspaceId: "workspace-1",
      threadId: "thread-1",
      userId: "user-1",
      assistantMessageId: "assistant-1",
      toolApprovalResume: {
        decisions: [],
        askUser: { status: "answered", answers: ["Cats"] },
      },
    }),
    { code: "USER_QUESTION_ENDED" },
  );
});

test("a page read for a turn that was ended is refused", async () => {
  setThreadMessages([
    message("user", { id: "user-1" }),
    message("assistant", {
      id: "assistant-1",
      metadata: {
        userMessageId: "user-1",
        isCancelled: true,
        errorCode: "CLIENT_CANCELLED",
      },
    }),
  ]);

  await assert.rejects(
    resolveResumeThreadStreamInput({
      workspaceId: "workspace-1",
      threadId: "thread-1",
      userId: "user-1",
      assistantMessageId: "assistant-1",
      toolApprovalResume: {
        decisions: [],
        currentPage: { status: "ok", captureId: "cap-1" },
      },
    }),
    { code: "USER_QUESTION_ENDED" },
  );
});

test("host refresh retains the original message fork and requests trusted same-human budget carry", async () => {
  const beforeInput = { threadId: "root-graph", checkpointId: "before-user" };
  setThreadMessages([
    message("user", {
      id: "same-human",
      metadata: { agentRunThreadIds: ["root-graph"] },
    }),
    message("assistant", {
      id: "old-assistant",
      metadata: {
        userMessageId: "same-human",
        agentCheckpoint: {
          beforeInput,
          final: { threadId: "root-graph", checkpointId: "after-user" },
        },
      },
    }),
  ]);
  const input = await resolveRefreshThreadStreamInput({
    workspaceId: "workspace-1",
    threadId: "thread-1",
    userId: "user-1",
    assistantMessageId: "old-assistant",
  });
  assert.equal(input.existingUserMessage?.id, "same-human");
  assert.equal(input.refreshAgentStepBudget, true);
  assert.equal(input.agentMode, "fork");
  assert.deepEqual(input.agentBaseCheckpoint, beforeInput);
});

const storedWebPage = {
  type: "web_page",
  id: "page-1",
  url: "https://example.com/a",
  title: "A page",
  text: "PAGE-SENTINEL",
  kind: "page",
  truncated: false,
};

function setThreadWithWebPage() {
  setThreadMessages([
    message("user", {
      id: "user-1",
      content: "",
      contentJson: { version: 1, parts: [storedWebPage] },
    }),
    message("assistant", {
      id: "assistant-1",
      metadata: {
        userMessageId: "user-1",
        agentCheckpoint: {
          final: {
            threadId: "agent-thread-1",
            checkpointId: "checkpoint-1",
          },
        },
      },
    }),
  ]);
}

const target = {
  workspaceId: "workspace-1",
  threadId: "thread-1",
  userId: "user-1",
};

test("edit without webPages keeps the stored ones", async () => {
  setThreadWithWebPage();
  const input = await resolveEditThreadStreamInput({
    ...target,
    content: "edited",
  });
  assert.deepEqual(input.existingWebPageParts, [storedWebPage]);
  assert.equal(input.webPages, undefined);
});

test("edit with an empty list removes the web pages", async () => {
  setThreadWithWebPage();
  const input = await resolveEditThreadStreamInput({
    ...target,
    content: "edited",
    webPagesProvided: true,
    webPages: [],
  });
  assert.deepEqual(input.webPages, []);
  assert.equal(input.existingWebPageParts, undefined);
});

test("refresh reuses the stored web pages", async () => {
  setThreadWithWebPage();
  const input = await resolveRefreshThreadStreamInput(target);
  assert.deepEqual(input.existingWebPageParts, [storedWebPage]);
});
