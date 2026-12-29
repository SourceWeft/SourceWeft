import { beforeEach, expect, test, vi } from "vitest";
import type { MessageRecord } from "../../content/types";
import type { ContentBillingPort } from "../../content/billing-port";

/**
 * The source open in preview joins one turn's reading scope (Issue #793).
 * The preparer is real; what it reads from the database is stubbed.
 */
const state = vi.hoisted(() => ({
  selection: [] as string[],
  messages: [] as unknown[],
  resolveViewing: vi.fn(),
  updateSelection: vi.fn(),
  // The user-message-building characterisation cases drive these. Defaults keep
  // the on-screen cases above unchanged: no image config, no uploads.
  chatProfileConfigJson: {} as Record<string, unknown>,
  createdMessages: [] as Array<{
    id?: string;
    role?: unknown;
    content: string;
    contentJson: unknown;
    metadata: Record<string, unknown>;
    parentMessageId?: unknown;
    createdBy?: unknown;
    recordActivity?: boolean;
  }>,
  uploadCalls: [] as unknown[],
  visionCompleteCalls: [] as Array<{ options: Record<string, unknown> }>,
}));

vi.mock("../../on-screen-context/viewing", () => ({
  resolveViewing: state.resolveViewing,
}));
vi.mock("../../workspace/guards", () => ({
  requireContentWorkspace: async () => ({ id: "ws", organizationId: "team" }),
}));
vi.mock("../thread/repository", () => ({
  findThreadRecord: async () => ({
    id: "thread",
    title: "Thread",
    origin: "user",
    personaId: null,
    modelSettings: {},
  }),
  updateThreadModelSettingsRecord: async () => null,
}));
vi.mock("../source-selection-service", () => ({
  loadThreadSourceSelection: async () => ({
    revision: 3,
    selectedSourceIds: state.selection,
  }),
  updateThreadSourceSelection: state.updateSelection,
}));
vi.mock("../../sources/service", () => ({
  resolveSourceIdsByTitles: async () => [],
  resolveSourceTreeScope: async (input: { selectedSourceIds: string[] }) => ({
    requestedSourceIds: input.selectedSourceIds,
    effectiveSourceIds: input.selectedSourceIds,
    selectedDirectoryIds: [],
    expandedDescendantSourceIds: [],
  }),
}));
vi.mock("./source-validation", () => ({ assertSourcesExist: async () => {} }));
vi.mock("../message-repository", () => ({
  findMessageRecord: async () => null,
  listMessageRecordsByThread: async () => state.messages,
  createMessageRecord: async (input: MessageRecord) => {
    // Capture the arguments at call time: `persistMessageProjection` and
    // `updateMessageMetadataRecord` below mutate the stored row's metadata
    // afterwards, so a later read would not show what this call received.
    state.createdMessages.push({
      id: input.id,
      role: input.role,
      content: input.content,
      contentJson: structuredClone(input.contentJson ?? null),
      metadata: structuredClone(input.metadata ?? {}),
      parentMessageId: input.parentMessageId,
      createdBy: input.createdBy,
      recordActivity: (input as { recordActivity?: boolean }).recordActivity,
    });
    const record = { ...input, createdAt: new Date(0).toISOString() };
    state.messages.push(record);
    return record;
  },
  updateMessageMetadataRecord: async (input: {
    messageId: string;
    metadata: Record<string, unknown>;
  }) => {
    const record = (state.messages as MessageRecord[]).find(
      (message) => message.id === input.messageId,
    );
    if (!record) return null;
    record.metadata = input.metadata;
    return record;
  },
  persistMessageProjection: async (input: {
    messageId: string;
    project: (current: MessageRecord) => {
      metadata: Record<string, unknown>;
    };
  }) => {
    const record = (state.messages as MessageRecord[]).find(
      (message) => message.id === input.messageId,
    )!;
    record.metadata = input.project(record).metadata;
    return record;
  },
}));
vi.mock("./model-resolution", () => ({
  resolveThreadChatProfile: async () => ({
    profileAlias: "chat",
    modelAlias: "model",
  }),
  resolveActiveChatProfileByAlias: async () => ({
    profileAlias: "chat",
    modelAlias: "model",
    configJson: state.chatProfileConfigJson,
  }),
}));
vi.mock("../model-settings", async (original) => ({
  ...(await original<typeof import("../model-settings")>()),
  pruneUnavailableThreadModelAliases: async (settings: unknown) => settings,
  validateThreadModelSettings: async () => undefined,
  resolveThreadModelSettingsSnapshots: async (settings: unknown) => settings,
}));
vi.mock("../../skills/selection", () => ({
  normalizeSkillIds: () => [],
  resolveSelectedSkills: async () => [],
}));
vi.mock("./turn-preflight", async (original) => ({
  ...(await original<typeof import("./turn-preflight")>()),
  // Reads the model profiles; nothing on screen depends on it.
  runTurnPreflights: async () => ({
    selections: {},
    turnState: {},
    messageMetadata: {},
  }),
}));

// --- Doubles for the user-message-building characterisation cases below. ---
// These replace only the leaf effects image/vision input would otherwise reach
// (object storage, the image decoder, and the billed vision gateway). The
// on-screen cases above send no images, so none of these are exercised there.
vi.mock("sharp", () => ({
  default: () => ({ metadata: async () => ({ width: 7, height: 11 }) }),
}));
vi.mock("../../sources/storage", async (original) => ({
  ...(await original<typeof import("../../sources/storage")>()),
  getContentStorageBucketName: () => "content-bucket",
  uploadChatImageObject: async (input: unknown) => {
    state.uploadCalls.push(input);
  },
}));
vi.mock("../../../shared/model-gateway/client", async (original) => ({
  ...(await original<typeof import("../../../shared/model-gateway/client")>()),
  resolveModelGatewayProfile: async () => ({
    gatewayConfigId: "vision-gateway",
    profileAlias: "vision-profile",
    modelAlias: "vision-model",
  }),
}));
vi.mock("../../workspace", async (original) => ({
  ...(await original<typeof import("../../workspace")>()),
  workspaceService: {
    resolveBillingOrganizationId: async () => "billing-team",
  },
}));
vi.mock("../../../shared/model-gateway", async (original) => ({
  ...(await original<typeof import("../../../shared/model-gateway")>()),
  openBilledModelGateway: async () => {
    const metered: unknown[] = [];
    return {
      gateway: {
        chat: {
          complete: async (_req: unknown, options: Record<string, unknown>) => {
            state.visionCompleteCalls.push({ options });
            metered.push({
              id: options.idempotencyKey,
              operation: options.operation,
              modelKind: "vision",
              modelAlias: options.modelAlias,
              profileAlias: options.profileAlias,
              gatewayConfigId: options.gatewayConfigId,
              usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 },
              billingStatus: "metered",
              consumedCredits: 5,
              billedBy: "provider_cost",
              skipReason: null,
              idempotencyKey: options.idempotencyKey,
              referenceId: options.referenceId,
              providerCostUsd: 0.005,
              pricingSnapshot: { input: 1 },
              billing: {
                teamId: "billing-team",
                availableCredits: 95,
                consumedThisCycle: 5,
                idempotencyReplayed: false,
              },
            });
            return {
              raw: { content: "A described image." },
              usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 },
              provider: "test-provider",
              providerModel: "test-provider/vision-model",
              routeDecision: { strategy: "default" },
            };
          },
        },
      },
      scope: { meteredCalls: () => metered },
    };
  },
}));

import { prepareThreadTurn } from "./preparer";

const request = {
  workspaceId: "ws",
  threadId: "thread",
  userId: "user",
  content: "what is this?",
};
const onScreen = {
  viewing: { kind: "source" as const, id: "open" },
  sidePanel: { version: 1 as const, canRead: ["text" as const] },
};
const openSource = {
  context: { kind: "source", id: "open", title: "Open paper" },
  sourceId: "open",
};

beforeEach(() => {
  state.selection = [];
  state.messages = [];
  state.updateSelection.mockReset();
  state.resolveViewing.mockReset().mockResolvedValue(null);
  state.chatProfileConfigJson = {};
  state.createdMessages = [];
  state.uploadCalls = [];
  state.visionCompleteCalls = [];
});

test("adds the open source to this turn only", async () => {
  state.selection = ["selected-1", "selected-2"];
  state.resolveViewing.mockResolvedValue(openSource);

  const prepared = await prepareThreadTurn({ ...request, onScreen });

  expect(prepared.sourceIds).toEqual(["selected-1", "selected-2", "open"]);
  expect(state.resolveViewing).toHaveBeenCalledWith({
    workspaceId: "ws",
    userId: "user",
    threadId: "thread",
    viewing: onScreen.viewing,
  });
  // Everything that records or shows the selection leaves it out; a refresh
  // replays `metadata.sourceIds` and would be refused an unselected one.
  expect(prepared.selectedSourceIds).toEqual(["selected-1", "selected-2"]);
  expect(prepared.sourceScope.effectiveSourceIds).toEqual([
    "selected-1",
    "selected-2",
  ]);
  expect(prepared.userMessage.metadata).toMatchObject({
    sourceIds: ["selected-1", "selected-2"],
    effectiveSourceIds: ["selected-1", "selected-2"],
    onScreen,
  });
  expect(prepared.onScreen).toEqual({
    viewing: openSource,
    sidePanel: onScreen.sidePanel,
  });
  expect(state.updateSelection).not.toHaveBeenCalled();
});

test("a turn that reads nothing can read the open source", async () => {
  state.selection = ["selected-1"];
  state.resolveViewing.mockResolvedValue(openSource);
  const prepared = await prepareThreadTurn({
    ...request,
    sourceIds: [],
    onScreen,
  });
  expect(prepared.sourceIds).toEqual(["open"]);
  expect(prepared.selectedSourceIds).toEqual([]);
});

test("an open source that is already selected is not listed twice", async () => {
  state.selection = ["open", "selected-1"];
  state.resolveViewing.mockResolvedValue(openSource);
  const prepared = await prepareThreadTurn({ ...request, onScreen });
  expect(prepared.sourceIds).toEqual(["open", "selected-1"]);
});

test("a preview that cannot be resolved leaves the turn as it was", async () => {
  state.selection = ["selected-1"];
  const prepared = await prepareThreadTurn({ ...request, onScreen });
  expect(prepared.sourceIds).toEqual(["selected-1"]);
  expect(prepared.onScreen).toEqual({
    viewing: null,
    sidePanel: onScreen.sidePanel,
  });
});

test("a turn with nothing on screen stores no on-screen facts", async () => {
  const prepared = await prepareThreadTurn(request);
  expect(prepared.onScreen).toBeNull();
  expect("onScreen" in prepared.userMessage.metadata).toBe(false);
});

test("the turn keeps the on-screen facts that took effect, for its assistant message", async () => {
  state.resolveViewing.mockResolvedValue(openSource);
  const resolved = await prepareThreadTurn({ ...request, onScreen });
  expect(resolved.onScreenRequest).toEqual(onScreen);

  state.resolveViewing.mockResolvedValue(null);
  const unresolved = await prepareThreadTurn({ ...request, onScreen });
  // A preview that did not resolve did not take effect.
  expect(unresolved.onScreenRequest).toEqual({ sidePanel: onScreen.sidePanel });

  expect((await prepareThreadTurn(request)).onScreenRequest).toBeNull();
});

test("a resume carries the page-read binding it was paused with", async () => {
  const recordedPageRead = { bound: true, wants: ["text" as const] };
  const prepared = await prepareThreadTurn({ ...request, recordedPageRead });
  expect(prepared.recordedPageRead).toEqual(recordedPageRead);
  expect((await prepareThreadTurn(request)).recordedPageRead).toBeNull();
});

// --- Characterisation: how the preparer builds and stores the user message ---
// These four cases pin the user-message-construction segment (save images →
// direct images or text description → attach web content → assemble the stored
// contentJson → persist) before Task 7 extracts it. They must keep passing
// unchanged after the extraction; if the extraction makes one fail, the
// extraction is wrong, not the test. (Issue #919.)

// A real 1x1 PNG, so `dataUrlToImageBuffer` accepts it and `saveChatInputImages`
// re-encodes the same bytes it was given. Built from the decoded bytes so the
// round-trip is exact regardless of base64 canonicalisation.
const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
).toString("base64")}`;

// For a turn with no mentioned sources, nothing on screen, no command and no
// invoked skill, these are every key the stored message metadata carries, in
// order. Pinning the set guards against the extraction dropping or adding one.
const EXPECTED_USER_MESSAGE_METADATA_KEYS = [
  "source",
  "sourceIds",
  "effectiveSourceIds",
  "skillIds",
  "options",
  "versionOf",
];

function expectBaseMetadata(metadata: Record<string, unknown>) {
  expect(Object.keys(metadata)).toEqual(EXPECTED_USER_MESSAGE_METADATA_KEYS);
  expect(metadata.source).toBe("api");
  expect(metadata.sourceIds).toEqual([]);
  expect(metadata.effectiveSourceIds).toEqual([]);
  expect(metadata.skillIds).toEqual([]);
  expect((metadata.options as { version?: number }).version).toBe(1);
  expect(metadata.versionOf).toBeNull();
}

test("pins the user message built for a plain text turn", async () => {
  const prepared = await prepareThreadTurn({ ...request, content: "Hello world" });

  const created = state.createdMessages.at(-1);
  expect(created).toBeDefined();
  expect(created!.content).toBe("Hello world");
  expect(created!.contentJson).toEqual({
    version: 1,
    parts: [{ type: "text", text: "Hello world" }],
  });
  expectBaseMetadata(created!.metadata);

  expect(prepared.agentMessageContent).toBe("Hello world");
  expect(prepared.imageParts).toEqual([]);
  expect(prepared.preflightBilling).toEqual([]);
  // The contentJson the preparer returns is the one it stored.
  expect(prepared.messageContentJson).toEqual(created!.contentJson);
  expect(state.uploadCalls).toHaveLength(0);
});

test("pins the user message built when the chat model takes images directly", async () => {
  state.chatProfileConfigJson = { supportsImageInput: true };

  const prepared = await prepareThreadTurn({
    ...request,
    content: "Describe this",
    images: [{ dataUrl: PNG_DATA_URL, fileName: "pic.png", sizeBytes: 123 }],
  });

  // Direct multimodal: the model gets the text and the image itself, no describe
  // pass and no preflight billing.
  expect(prepared.agentMessageContent).toEqual([
    { type: "text", text: "Describe this" },
    { type: "image_url", image_url: { url: PNG_DATA_URL } },
  ]);
  expect(prepared.preflightBilling).toEqual([]);
  expect(state.uploadCalls).toHaveLength(1);

  expect(prepared.imageParts).toHaveLength(1);
  const part = prepared.imageParts[0]!;
  expect(part).toMatchObject({
    type: "image",
    fileName: "pic.png",
    mimeType: "image/png",
    sizeBytes: 123,
    width: 7,
    height: 11,
    storageBucket: "content-bucket",
  });
  // The id/storageKey/url are freshly generated; pin their presence and shape.
  expect(Object.keys(part).sort()).toEqual([
    "fileName",
    "height",
    "id",
    "mimeType",
    "sizeBytes",
    "storageBucket",
    "storageKey",
    "type",
    "url",
    "width",
  ]);
  expect(typeof part.id).toBe("string");
  expect(typeof part.storageKey).toBe("string");
  expect(typeof part.url).toBe("string");

  const created = state.createdMessages.at(-1)!;
  expect(created.content).toBe("Describe this");
  const parts = (created.contentJson as { parts: Array<Record<string, unknown>> })
    .parts;
  expect(parts).toHaveLength(2);
  expect(parts[0]).toEqual({ type: "text", text: "Describe this" });
  expect(parts[1]).toMatchObject({ type: "image", fileName: "pic.png" });
  expectBaseMetadata(created.metadata);
  expect(prepared.messageContentJson).toEqual(created.contentJson);
});

test("pins the user message built when images are described for the chat model", async () => {
  // configJson stays empty → the chat model does not accept images directly, so
  // the vision model describes them and the chat model gets the text.
  const prepared = await prepareThreadTurn(
    {
      ...request,
      content: "What is in this?",
      images: [{ dataUrl: PNG_DATA_URL, fileName: "receipt.png", sizeBytes: 321 }],
    },
    { billing: {} as ContentBillingPort },
  );

  expect(typeof prepared.agentMessageContent).toBe("string");
  expect(prepared.agentMessageContent).toContain("What is in this?");
  expect(prepared.agentMessageContent).toContain("A described image.");
  expect(prepared.agentMessageContent).toContain("receipt.png");

  expect(prepared.imageParts).toHaveLength(1);
  expect(prepared.imageParts[0]).toMatchObject({
    type: "image",
    fileName: "receipt.png",
    visionDescription: "A described image.",
    visionModelAlias: "vision-model",
    visionProfileAlias: "vision-profile",
  });

  expect(prepared.preflightBilling).toHaveLength(1);
  expect(prepared.preflightBilling[0]).toMatchObject({
    operation: "chat.vision_fallback",
    modelKind: "vision",
    modelAlias: "vision-model",
    profileAlias: "vision-profile",
    consumedCredits: 5,
    billedBy: "provider_cost",
    skipReason: null,
    usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 },
  });

  const created = state.createdMessages.at(-1)!;
  expect(created.content).toBe("What is in this?");
  const parts = (created.contentJson as { parts: Array<Record<string, unknown>> })
    .parts;
  expect(parts).toHaveLength(2);
  expect(parts[0]).toEqual({ type: "text", text: "What is in this?" });
  expect(parts[1]).toMatchObject({
    type: "image",
    visionDescription: "A described image.",
  });
  expectBaseMetadata(created.metadata);
  expect(prepared.messageContentJson).toEqual(created.contentJson);
});

test("pins the user message built for a turn carrying web page content", async () => {
  const webPage = {
    url: "https://example.com/a",
    title: "A page",
    text: "PAGE-SENTINEL",
    kind: "page" as const,
    truncated: false,
  };

  const prepared = await prepareThreadTurn({
    ...request,
    content: "Check this page",
    webPages: [webPage],
  });

  // The page block is appended after the model text, behind the untrusted
  // preamble, and never reaches the image path.
  expect(typeof prepared.agentMessageContent).toBe("string");
  expect(prepared.agentMessageContent).toContain("Check this page");
  expect(prepared.agentMessageContent).toContain("PAGE-SENTINEL");
  expect(prepared.agentMessageContent).toContain("untrusted reference material");
  expect(prepared.imageParts).toEqual([]);
  expect(prepared.preflightBilling).toEqual([]);

  const created = state.createdMessages.at(-1)!;
  expect(created.content).toBe("Check this page");
  const parts = (created.contentJson as { parts: Array<Record<string, unknown>> })
    .parts;
  expect(parts).toHaveLength(2);
  expect(parts[0]).toEqual({ type: "text", text: "Check this page" });
  expect(parts[1]).toMatchObject({
    type: "web_page",
    url: "https://example.com/a",
    title: "A page",
    text: "PAGE-SENTINEL",
    kind: "page",
    truncated: false,
  });
  expect(typeof (parts[1] as { id?: unknown }).id).toBe("string");
  expectBaseMetadata(created.metadata);
  expect(prepared.messageContentJson).toEqual(created.contentJson);
});

test("writes no second row when the user message already exists", async () => {
  // The resume/retry path: the caller hands the preparer the user message it
  // already stored. The preparer must reuse that row, not write a new one.
  const existingUserMessage = {
    id: "existing-user-message",
    teamId: "team",
    workspaceId: "ws",
    threadId: "thread",
    parentMessageId: null,
    role: "user",
    content: "Resumed question",
    createdBy: "user",
    model: null,
    creditsConsumed: null,
    contentJson: {
      version: 1,
      parts: [{ type: "text", text: "Resumed question" }],
    },
    metadata: {},
    createdAt: new Date(0).toISOString(),
  } as MessageRecord;
  // The run-origin projection reads this row back by id, so it must be present
  // in the thread's messages.
  state.messages = [existingUserMessage];

  const prepared = await prepareThreadTurn({ ...request, existingUserMessage });

  // No user-message row was created; the existing row is reused as-is.
  expect(state.createdMessages).toHaveLength(0);
  expect(prepared.createdUserMessage).toBe(false);
  expect(prepared.userMessage.id).toBe("existing-user-message");
});
