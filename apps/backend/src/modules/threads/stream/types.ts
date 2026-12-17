import type { ChatInputWebPage, OnScreen } from "@sourceweft/contracts";
import type { LlmExecutionConfig } from "../../content/model-gateway-audit";
import type { ToolApprovalResume } from "@sourceweft/contracts";
import type {
  ChatInputImage,
  ThreadInvocationSelection,
  ThreadCommandSelection,
  ThreadToolsSelection,
} from "../turn/types";

export type RefreshThreadInput = {
  localCaller?: import("../../devices/access").LocalExecutionCaller;
  workspaceId: string;
  threadId: string;
  userId: string;
  mentionedSourceIds?: string[];
  sourceIds?: string[];
  sourceSelectionRevision?: number;
  tools?: ThreadToolsSelection;
  command?: ThreadCommandSelection;
  invocation?: ThreadInvocationSelection;
  timezone?: string;
  /** A resume ignores this and keeps the original message's. */
  onScreen?: OnScreen;
  userMessageId?: string;
  assistantMessageId?: string;
  idempotencyKey?: string;
  llm?: LlmExecutionConfig;
  image?: LlmExecutionConfig;
  vision?: LlmExecutionConfig;
  imageProfileAlias?: string | null;
  visionProfileAlias?: string | null;
  toolApprovalResume?: ToolApprovalResume | null;
  mcpInstallIds?: string[];
};

export type ResumeThreadInput = RefreshThreadInput & {
  assistantMessageId: string;
  toolApprovalResume: ToolApprovalResume;
};

export type EditThreadInput = RefreshThreadInput & {
  content: string;
  imagesProvided?: boolean;
  images?: ChatInputImage[];
  webPagesProvided?: boolean;
  webPages?: ChatInputWebPage[];
};
