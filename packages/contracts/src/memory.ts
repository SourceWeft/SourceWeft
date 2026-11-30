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
