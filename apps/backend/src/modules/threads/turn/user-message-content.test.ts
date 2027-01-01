import { beforeEach, expect, test, vi } from "vitest";
import { ContentError } from "../../content/errors";
import type { ContentBillingPort } from "../../content/billing-port";
import type { MessageRecord } from "../../content/types";
import type { ChatMessageImagePart, PreparedThreadTurn } from "./types";

/**
 * Unit tests for the shared user-message-construction helpers extracted from
 * `prepareThreadTurn` (Task 7, Issue #919). The four input cases assert the
 * same values the `preparer-on-screen.test.ts` characterisation cases pin for
 * `prepareThreadTurn`, proving the extraction preserved behaviour. Only the leaf
 * effects (object storage, the image decoder, the billed vision gateway, the
 * message repository) are stubbed; `buildUserMessageContent` and the vision
 * fallback it calls run for real.
 */
const state = vi.hoisted(() => ({
  uploadCalls: [] as unknown[],
  visionCompleteCalls: [] as Array<{ options: Record<string, unknown> }>,
  createMessageCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("sharp", () => ({
  default: () => ({ metadata: async () => ({ width: 7, height: 11 }) }),
}));
vi.mock("../../sources/storage", async (original) => ({
  ...(await original<typeof import("../../sources/storage")>()),
  getContentStorageBucketName: () => "content-bucket",
  uploadChatImageObject: async (input: unknown) => {
    state.uploadCalls.push(input);
  },
  downloadChatImageObject: async () => Buffer.from("downloaded-bytes"),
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
vi.mock("../message-repository", () => ({
  createMessageRecord: async (input: Record<string, unknown>) => {
    state.createMessageCalls.push(input);
    return { ...input, createdAt: new Date(0).toISOString() } as MessageRecord;
  },
}));

import {
  buildUserMessageContent,
  persistUserMessage,
  type UserMessageContentInput,
} from "./user-message-content";

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
).toString("base64")}`;

const workspace = {
  id: "ws",
  organizationId: "team",
} as PreparedThreadTurn["workspace"];

function chatProfile(configJson: Record<string, unknown>) {
  return {
    profileAlias: "chat",
    modelAlias: "model",
    gatewayConfigId: "chat-gateway",
    kind: "chat",
    providerKind: "openrouter",
    configJson,
  } as PreparedThreadTurn["chatProfile"];
}

function baseInput(
  overrides: Partial<UserMessageContentInput> & {
    configJson?: Record<string, unknown>;
  } = {},
): UserMessageContentInput {
  const { configJson, ...rest } = overrides;
  return {
    workspace,
    threadId: "thread",
    userId: "user",
    userMessageId: "user-message-1",
    runTraceId: "user-message-1",
    displayText: "",
    agentText: "",
    modelAlias: "model",
    chatProfile: chatProfile(configJson ?? {}),
    vision: {
      requestedProfileAlias: undefined,
      threadProfileAlias: null,
      execution: undefined,
    },
    ...rest,
  };
}

beforeEach(() => {
  state.uploadCalls = [];
  state.visionCompleteCalls = [];
  state.createMessageCalls = [];
});

test("builds a plain text user message", async () => {
  const content = await buildUserMessageContent(
    baseInput({ displayText: "Hello world", agentText: "Hello world" }),
    {},
  );

  expect(content.agentMessageContent).toBe("Hello world");
  expect(content.imageParts).toEqual([]);
  expect(content.webPageParts).toEqual([]);
  expect(content.preflightBilling).toEqual([]);
  expect(content.preflightThinkingSteps).toEqual([]);
  expect(content.messageContentJson).toEqual({
    version: 1,
    parts: [{ type: "text", text: "Hello world" }],
  });
  expect(state.uploadCalls).toHaveLength(0);
});

test("builds direct multimodal content when the chat model takes images", async () => {
  const content = await buildUserMessageContent(
    baseInput({
      displayText: "Describe this",
      agentText: "Describe this",
      configJson: { supportsImageInput: true },
      images: [{ dataUrl: PNG_DATA_URL, fileName: "pic.png", sizeBytes: 123 }],
    }),
    {},
  );

  expect(content.agentMessageContent).toEqual([
    { type: "text", text: "Describe this" },
    { type: "image_url", image_url: { url: PNG_DATA_URL } },
  ]);
  expect(content.preflightBilling).toEqual([]);
  expect(state.uploadCalls).toHaveLength(1);

  expect(content.imageParts).toHaveLength(1);
  const part = content.imageParts[0]!;
  expect(part).toMatchObject({
    type: "image",
    fileName: "pic.png",
    mimeType: "image/png",
    sizeBytes: 123,
    width: 7,
    height: 11,
    storageBucket: "content-bucket",
  });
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

  // The capability step records that the chat model took the image directly.
  expect(content.preflightThinkingSteps.map((step) => step.id)).toEqual([
    "vision-capability-check",
  ]);

  expect(content.messageContentJson.parts).toHaveLength(2);
  expect(content.messageContentJson.parts[0]).toEqual({
    type: "text",
    text: "Describe this",
  });
  expect(content.messageContentJson.parts[1]).toMatchObject({
    type: "image",
    fileName: "pic.png",
  });
});

test("describes images for a chat model that cannot take them", async () => {
  const content = await buildUserMessageContent(
    baseInput({
      displayText: "What is in this?",
      agentText: "What is in this?",
      images: [{ dataUrl: PNG_DATA_URL, fileName: "receipt.png", sizeBytes: 321 }],
    }),
    { billing: {} as ContentBillingPort },
  );

  expect(typeof content.agentMessageContent).toBe("string");
  expect(content.agentMessageContent).toContain("What is in this?");
  expect(content.agentMessageContent).toContain("A described image.");
  expect(content.agentMessageContent).toContain("receipt.png");

  expect(content.imageParts).toHaveLength(1);
  expect(content.imageParts[0]).toMatchObject({
    type: "image",
    fileName: "receipt.png",
    visionDescription: "A described image.",
    visionModelAlias: "vision-model",
    visionProfileAlias: "vision-profile",
  });

  expect(content.preflightBilling).toHaveLength(1);
  expect(content.preflightBilling[0]).toMatchObject({
    operation: "chat.vision_fallback",
    modelKind: "vision",
    modelAlias: "vision-model",
    profileAlias: "vision-profile",
    consumedCredits: 5,
    billedBy: "provider_cost",
    skipReason: null,
    usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 },
  });

  expect(content.preflightThinkingSteps.map((step) => step.id)).toEqual([
    "vision-capability-check",
    "vision-fallback-describe",
  ]);

  expect(content.messageContentJson.parts).toHaveLength(2);
  expect(content.messageContentJson.parts[0]).toEqual({
    type: "text",
    text: "What is in this?",
  });
  expect(content.messageContentJson.parts[1]).toMatchObject({
    type: "image",
    visionDescription: "A described image.",
  });
});

test("refuses to describe images when no billing port is given", async () => {
  const error = await buildUserMessageContent(
    baseInput({
      displayText: "What is in this?",
      agentText: "What is in this?",
      // Chat profile without image input + a freshly submitted image that has
      // no stored description, so the describe (paid) path is the only option.
      images: [{ dataUrl: PNG_DATA_URL, fileName: "receipt.png", sizeBytes: 321 }],
    }),
    {}, // billing port omitted
  ).then(
    () => {
      throw new Error("expected buildUserMessageContent to reject");
    },
    (reason: unknown) => reason,
  );

  expect(error).toBeInstanceOf(ContentError);
  expect(error).toMatchObject({ statusCode: 500, code: "BILLING_UNAVAILABLE" });

  // Side-effect order pinned from the current code: the submitted image is
  // saved (uploaded) first, then the billing guard throws *before*
  // buildVisionFallback runs, so no vision model call is ever made.
  expect(state.uploadCalls).toHaveLength(1);
  expect(state.visionCompleteCalls).toHaveLength(0);
});

test("appends web page content to the model text and the stored message", async () => {
  const content = await buildUserMessageContent(
    baseInput({
      displayText: "Check this page",
      agentText: "Check this page",
      webPages: [
        {
          url: "https://example.com/a",
          title: "A page",
          text: "PAGE-SENTINEL",
          kind: "page",
          truncated: false,
        },
      ],
    }),
    {},
  );

  expect(typeof content.agentMessageContent).toBe("string");
  expect(content.agentMessageContent).toContain("Check this page");
  expect(content.agentMessageContent).toContain("PAGE-SENTINEL");
  expect(content.agentMessageContent).toContain("untrusted reference material");
  expect(content.imageParts).toEqual([]);
  expect(content.preflightBilling).toEqual([]);

  expect(content.webPageParts).toHaveLength(1);
  expect(content.webPageParts[0]).toMatchObject({
    type: "web_page",
    url: "https://example.com/a",
    title: "A page",
    text: "PAGE-SENTINEL",
    kind: "page",
    truncated: false,
  });

  expect(content.messageContentJson.parts).toHaveLength(2);
  expect(content.messageContentJson.parts[0]).toEqual({
    type: "text",
    text: "Check this page",
  });
  expect(content.messageContentJson.parts[1]).toMatchObject({
    type: "web_page",
    text: "PAGE-SENTINEL",
  });
});

test("uses the message id in the vision idempotency key", async () => {
  const content = await buildUserMessageContent(
    baseInput({
      userMessageId: "user-message-1",
      runTraceId: "user-message-1",
      displayText: "What is in this?",
      agentText: "What is in this?",
      images: [{ dataUrl: PNG_DATA_URL, fileName: "receipt.png", sizeBytes: 321 }],
    }),
    { billing: {} as ContentBillingPort },
  );

  const imageId = content.imageParts[0]!.id;
  expect(state.visionCompleteCalls).toHaveLength(1);
  const options = state.visionCompleteCalls[0]!.options;
  expect(options.idempotencyKey).toBe(`vision-fallback:user-message-1:${imageId}`);
  expect(options.referenceId).toBe(
    `thread:thread:message:user-message-1:image:${imageId}:vision-fallback`,
  );
});

test("reuses saved image parts without uploading again", async () => {
  const existingPart: ChatMessageImagePart = {
    type: "image",
    id: "img-stored-1",
    fileName: "stored.png",
    mimeType: "image/png",
    sizeBytes: 999,
    width: 3,
    height: 4,
    storageBucket: "content-bucket",
    storageKey: "workspaces/ws/chat-images/stored/img-stored-1-stored.png",
    url: "/old-url",
  };

  const content = await buildUserMessageContent(
    baseInput({
      displayText: "Describe this again",
      agentText: "Describe this again",
      configJson: { supportsImageInput: true },
      existingImageParts: [existingPart],
    }),
    {},
  );

  // No image was submitted, so nothing is uploaded; the stored object is reused.
  expect(state.uploadCalls).toHaveLength(0);
  expect(content.imageParts).toHaveLength(1);
  expect(content.imageParts[0]!.storageKey).toBe(existingPart.storageKey);
  expect(content.imageParts[0]!.id).toBe("img-stored-1");
});

test("persistUserMessage forwards the message to the repository verbatim", async () => {
  const metadata = { source: "api", custom: { kept: true } };
  const contentJson = { version: 1 as const, parts: [] };

  const record = await persistUserMessage({
    id: "user-message-1",
    workspace,
    threadId: "thread",
    userId: "user",
    parentMessageId: "parent-1",
    displayText: "Hello",
    contentJson,
    metadata,
    recordActivity: true,
  });

  expect(state.createMessageCalls).toHaveLength(1);
  expect(state.createMessageCalls[0]).toEqual({
    id: "user-message-1",
    teamId: "team",
    workspaceId: "ws",
    threadId: "thread",
    parentMessageId: "parent-1",
    role: "user",
    content: "Hello",
    contentJson,
    createdBy: "user",
    recordActivity: true,
    metadata,
  });
  expect(record).toMatchObject({ id: "user-message-1", role: "user" });
});
