import { tool } from "langchain";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import {
  MEMORY_FORGET_TOOL_NAME,
  MEMORY_SAVE_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import {
  MEMORY_TOOL_RESULT_TYPE,
  type MemoryScope,
  type MemoryToolResult,
  type MemoryToolUndo,
} from "@sourceweft/contracts/memory";
import { logger } from "../../shared/logger";
import {
  forgetMemory,
  listMemories,
  saveMemory,
  type SaveMemoryResult,
} from "./service";
import type { MemoryActor } from "./repository";

/**
 * Everything a memory tool call needs that the model must never choose: who the
 * memory belongs to, which chat and message produced it, and whether this turn
 * runs on the user's own key. It is closed over when the tools are built, so the
 * tool schema carries nothing but the memory itself.
 */
export type MemoryAgentToolContext = MemoryActor & {
  threadId: string;
  sourceMessageId: string;
  fromByok: boolean;
};

/**
 * How eagerly `memory_save` should be used this turn. `autoSave` mirrors the
 * user's `memory.autoExtract` setting: on (the default) the model is told to
 * save lasting preferences and facts on its own; off, only when the user asks
 * in this very turn. Everything else about the tool — the sensitive-data bar,
 * the scope rules, the id/locked handling — is the same either way.
 */
export type MemoryAgentToolOptions = {
  autoSave?: boolean;
};

/** When to reach for `memory_save`, as the model should hear it. */
const MEMORY_SAVE_AUTO_LEAD =
  "Save a long-term memory about THIS user so later chats remember it. Save on " +
  "your own, without being asked, lasting preferences and facts the user states " +
  "about themselves or how they want you to work; do NOT save one-off task " +
  "details. Do not duplicate a memory already in your memory context — change " +
  "it by passing its id instead. When two of your existing memories say the " +
  "same thing, tidy them: update the one to keep (by its id) and forget the " +
  "other with memory_forget; never touch a locked memory this way.";

const MEMORY_SAVE_MANUAL_LEAD =
  "Save a long-term memory about THIS user so later chats remember it. Call it " +
  "only when the user explicitly asks you in this turn to remember something; " +
  "do not save anything on your own.";

/** The restrictions that hold however the save was prompted. */
const MEMORY_SAVE_SHARED_GUIDANCE =
  "Record only durable facts or preferences the user stated about themselves " +
  "or how they want you to work. Do NOT record: secrets, API keys, passwords, " +
  "government IDs, financial account numbers, health or other sensitive " +
  "personal data; skill procedures; persona or system instructions; anything " +
  "the user did not actually say. scope 'user' is only for how the user wants " +
  "you to answer or behave in every chat (answer preferences); put everything " +
  "else — and anything you are unsure about — in 'workspace'. To change an " +
  "existing memory pass its id (shown in your memory context); omit id to add a " +
  "new one. A memory shown as locked was written by the user by hand — edit it " +
  "only when the user explicitly asks you to in this turn. Content is capped at " +
  "500 characters.";

const MEMORY_SAVE_AUTO_LEAD_ZH =
  "在用户说出关于自己的长期偏好或事实时主动保存，无需用户要求；不保存一次性的" +
  "任务细节；记忆上下文中已有的条目不要重复保存，按 id 更新。若已有两条记忆表达" +
  "同一件事，顺手整理：保留其一并按 id 更新，另一条用 memory_forget 删除；locked 条目不要这样处理。";

const MEMORY_SAVE_MANUAL_LEAD_ZH =
  "仅在用户本轮明确要求记住某事时才调用，不要主动保存。";

const MEMORY_SAVE_SHARED_GUIDANCE_ZH =
  "记录本人说过的持久事实或偏好；不记密钥、证件号、财务账号、" +
  "健康等敏感信息、skill 流程或 persona 设定；'user' 仅用于跨会话的回答偏好，" +
  "拿不准就用 'workspace'；locked 条目仅在用户本轮明确要求时才改。";

/** The `memory_save` description for this turn's save mode, bilingual. */
function memorySaveDescription(autoSave: boolean): string {
  const lead = autoSave ? MEMORY_SAVE_AUTO_LEAD : MEMORY_SAVE_MANUAL_LEAD;
  const leadZh = autoSave
    ? MEMORY_SAVE_AUTO_LEAD_ZH
    : MEMORY_SAVE_MANUAL_LEAD_ZH;
  return `${lead} ${MEMORY_SAVE_SHARED_GUIDANCE} ${leadZh}${MEMORY_SAVE_SHARED_GUIDANCE_ZH}`;
}

/** The shared body of the `memory_forget` description, used in both modes. */
const MEMORY_FORGET_BASE =
  "Forget (soft-delete) one of THIS user's long-term memories, named by its id " +
  "(shown in your memory context). The change can be undone from the chat.";

/**
 * The extra licence to forget a duplicate while tidying, given only when saving
 * on its own is enabled. With it off, `memory_forget` stays strictly an
 * explicit-request tool, matching `memory_save`.
 */
const MEMORY_FORGET_TIDY_CLAUSE =
  " You may also forget a memory that another of your memories now covers, when " +
  "you are merging duplicates on your own while chatting; never forget a locked " +
  "memory this way. 整理重复记忆时也可删除已被另一条覆盖的那条；locked 条目除外。";

const MEMORY_FORGET_REQUEST_ONLY =
  " Otherwise use it only when the user asks to forget, drop, or stop " +
  "remembering something. 仅当用户要求忘记某条记忆时使用，按记忆上下文中的 id 指定。";

/** The `memory_forget` description for this turn's save mode. */
function memoryForgetDescription(autoSave: boolean): string {
  return autoSave
    ? `${MEMORY_FORGET_BASE}${MEMORY_FORGET_TIDY_CLAUSE}${MEMORY_FORGET_REQUEST_ONLY}`
    : `${MEMORY_FORGET_BASE} Use it only when the user asks to forget, drop, or ` +
        "stop remembering something. 仅当用户要求忘记某条记忆时使用，按记忆上下文中的 id 指定。";
}

const saveSchema = z
  .object({
    content: z
      .string()
      .describe("The memory to store, in the user's own terms."),
    scope: z
      .enum(["user", "workspace"])
      .describe(
        "'user' for cross-chat answer preferences; 'workspace' otherwise.",
      ),
    id: z
      .string()
      .optional()
      .describe("Id of an existing memory to update; omit to add a new one."),
  })
  .strict();

const forgetSchema = z
  .object({
    id: z.string().describe("Id of the memory to forget."),
  })
  .strict();

/** Human-readable guidance the model gets back for each refusal code. */
function messageForCode(code: string): string {
  switch (code) {
    case "LIMIT":
      return "This memory scope is full; forget something first or do not store this.";
    case "TOO_LONG":
      return "The memory is longer than 500 characters; shorten it.";
    case "EMPTY":
      return "The memory is empty; write the fact or preference to remember.";
    case "SENSITIVE":
      return "That looks like sensitive data (a secret, ID or account); it was not stored.";
    case "LOCKED":
      return "That memory is locked by the user and was not changed.";
    case "NOT_FOUND":
      return "No memory of yours has that id.";
    default:
      return "The memory could not be saved; do not retry automatically.";
  }
}

function failure(code: string): MemoryToolResult {
  return {
    type: MEMORY_TOOL_RESULT_TYPE,
    ok: false,
    code,
    message: messageForCode(code),
  };
}

/** How the chat card should undo a successful save result. */
function undoForSave(
  result: Extract<SaveMemoryResult, { ok: true }>,
): MemoryToolUndo | null {
  if (result.action !== "updated") {
    return result.action === "added" ? { kind: "remove" } : null;
  }
  const scopeChanged = result.previousScope !== result.memory.scope;
  if (result.versionId !== null) {
    return scopeChanged
      ? {
          kind: "revertMove",
          versionId: result.versionId,
          toScope: result.previousScope,
        }
      : { kind: "revert", versionId: result.versionId };
  }
  return scopeChanged ? { kind: "move", toScope: result.previousScope } : null;
}

function success(
  action: "added" | "updated" | "unchanged" | "forgotten",
  memory: { id: string; scope: MemoryScope; content: string },
  undo: MemoryToolUndo | null,
): MemoryToolResult {
  return {
    type: MEMORY_TOOL_RESULT_TYPE,
    ok: true,
    action,
    memory: { id: memory.id, scope: memory.scope, content: memory.content },
    undo,
  };
}

/**
 * The root agent's `memory_save` and `memory_forget` tools for one turn. The
 * bodies never throw into the agent: an unexpected failure comes back as an
 * ordinary `{ ok: false }` result, because a thrown tool error takes the turn —
 * and the process — down under the LangChain stream.
 */
export function createMemoryAgentTools(
  context: MemoryAgentToolContext,
  options: MemoryAgentToolOptions = {},
): StructuredToolInterface[] {
  const autoSave = options.autoSave ?? true;
  const actor: MemoryActor = {
    userId: context.userId,
    teamId: context.teamId,
    workspaceId: context.workspaceId,
  };

  const save = tool(
    async (args: z.infer<typeof saveSchema>): Promise<MemoryToolResult> => {
      try {
        const result = await saveMemory(actor, {
          content: args.content,
          scope: args.scope,
          id: args.id,
          origin: "tool",
          sourceThreadId: context.threadId,
          sourceMessageId: context.sourceMessageId,
          fromByok: context.fromByok,
        });
        return result.ok
          ? success(result.action, result.memory, undoForSave(result))
          : failure(result.code);
      } catch (error) {
        logger.error("memory_save tool failed", {
          threadId: context.threadId,
          error: error instanceof Error ? error.message : String(error),
        });
        return failure("ERROR");
      }
    },
    {
      name: MEMORY_SAVE_TOOL_NAME,
      description: memorySaveDescription(autoSave),
      schema: saveSchema,
    },
  );

  const forget = tool(
    async (args: z.infer<typeof forgetSchema>): Promise<MemoryToolResult> => {
      try {
        // Read first so the result (and the chat card) can show which memory
        // went, and so a replay that finds it already gone fails cleanly rather
        // than reporting a second success.
        const { user, workspace } = await listMemories(actor);
        const existing = [...user, ...workspace].find(
          (memory) => memory.id === args.id,
        );
        if (!existing) return failure("NOT_FOUND");
        const removed = await forgetMemory(actor, args.id);
        if (!removed) return failure("NOT_FOUND");
        return success("forgotten", existing, { kind: "restore" });
      } catch (error) {
        logger.error("memory_forget tool failed", {
          threadId: context.threadId,
          error: error instanceof Error ? error.message : String(error),
        });
        return failure("ERROR");
      }
    },
    {
      name: MEMORY_FORGET_TOOL_NAME,
      description: memoryForgetDescription(autoSave),
      schema: forgetSchema,
    },
  );

  return [save, forget];
}
