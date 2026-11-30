import { z } from "zod";

/** `user` follows the person everywhere; `workspace` is theirs in one workspace. */
export const memoryScopeSchema = z.enum(["user", "workspace"]);
/** How a memory was written: by hand, by the chat tool, or by extraction. */
export const memoryOriginSchema = z.enum(["manual", "tool", "auto"]);

/** Limits are per user; the workspace ones are per user per workspace. */
export const MEMORY_LIMITS = {
  contentMaxChars: 500,
  user: { maxItems: 20, maxTotalChars: 1500 },
  workspace: { maxItems: 50, maxTotalChars: 4000 },
} as const;

const memoryContentSchema = z
  .string()
  .trim()
  .min(1)
  .max(MEMORY_LIMITS.contentMaxChars);

export const memorySchema = z.object({
  id: z.string(),
  scope: memoryScopeSchema,
  content: z.string(),
  origin: memoryOriginSchema,
  locked: z.boolean(),
  sourceThreadId: z.string().nullable(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});

export const memoryListResponseSchema = z.object({
  user: z.array(memorySchema),
  workspace: z.array(memorySchema),
  workspaceEnabled: z.boolean(),
  autoExtractAvailable: z.boolean(),
});

export const createMemoryRequestSchema = z
  .object({
    content: memoryContentSchema,
    scope: memoryScopeSchema,
  })
  .strict();

export const updateMemoryRequestSchema = z
  .object({
    content: memoryContentSchema.optional(),
    scope: memoryScopeSchema.optional(),
  })
  .strict()
  .refine((value) => value.content !== undefined || value.scope !== undefined, {
    message: "At least one memory field must be provided",
  });

/** Body of the workspace and chat memory switches. */
export const setMemoryEnabledRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict();

/**
 * Marks a chat memory tool's result. Two jobs ride on this one literal: the
 * chat card recognizes a memory result it should render with undo, and every
 * observability writer treats a payload carrying it as private memory and
 * redacts it (an admin reading a trace must never see a member's memory text,
 * though the owner's own transcript keeps it). Keep it in sync with the copy in
 * `packages/model-gateway/src/observe/redact.ts`, which cannot import contracts.
 */
export const MEMORY_TOOL_RESULT_TYPE = "memory_tool_result" as const;

/** What a memory tool did, as named in its result and the chat card. */
export type MemoryToolAction = "added" | "updated" | "unchanged" | "forgotten";

/** The subset of a memory the chat card needs to show and undo a change. */
export type MemoryToolResultMemory = {
  id: string;
  scope: MemoryScope;
  content: string;
};

/** The JSON a `memory_save` / `memory_forget` call returns to the model. */
export type MemoryToolResult =
  | {
      type: typeof MEMORY_TOOL_RESULT_TYPE;
      ok: true;
      action: MemoryToolAction;
      memory: MemoryToolResultMemory;
    }
  | {
      type: typeof MEMORY_TOOL_RESULT_TYPE;
      ok: false;
      code: string;
      message: string;
    };

export type SetMemoryEnabledRequest = z.infer<
  typeof setMemoryEnabledRequestSchema
>;
export type MemoryWriteResponse = {
  action: "added" | "updated" | "unchanged";
  memory: Memory;
};
export type MemoryChangeResponse = { ok: true };
export type ClearMemoriesResponse = { deleted: number };
export type MemorySettingsResponse = { enabled: boolean };
export type ThreadMemoryResponse = { threadId: string; enabled: boolean };
export type MemoryScope = z.infer<typeof memoryScopeSchema>;
export type MemoryOrigin = z.infer<typeof memoryOriginSchema>;
export type Memory = z.infer<typeof memorySchema>;
export type MemoryListResponse = z.infer<typeof memoryListResponseSchema>;
export type CreateMemoryRequest = z.infer<typeof createMemoryRequestSchema>;
export type UpdateMemoryRequest = z.infer<typeof updateMemoryRequestSchema>;
