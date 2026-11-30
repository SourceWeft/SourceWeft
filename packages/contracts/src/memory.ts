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

/**
 * Length of a memory in Unicode code points, counted the same way wherever a
 * memory is measured so the contract and the service never disagree over an
 * astral character (which `String.prototype.length` would count as two).
 */
export function memoryContentLength(content: string): number {
  return [...content].length;
}

const memoryContentSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => memoryContentLength(value) <= MEMORY_LIMITS.contentMaxChars,
    {
      message: `Memory must be at most ${MEMORY_LIMITS.contentMaxChars} characters`,
    },
  );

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

/**
 * Exactly how the chat card undoes one successful memory change. The card never
 * guesses from the action: a scope-only move writes no version row, so undoing
 * it must move the scope back, not revert to unrelated older text; a content
 * change carries the `versionId` it wrote so a revert only ever unwinds this
 * very edit and refuses once a later edit has moved the memory on.
 */
export type MemoryToolUndo =
  // A fresh memory is undone by removing it; a forget by restoring it.
  | { kind: "remove" }
  | { kind: "restore" }
  // Content changed (a version was written): revert, guarded by that version.
  | { kind: "revert"; versionId: string }
  // Only the scope moved: move it back to where it was.
  | { kind: "move"; toScope: MemoryScope }
  // Both changed: revert the content (guarded) and move the scope back.
  | { kind: "revertMove"; versionId: string; toScope: MemoryScope };

/** The JSON a `memory_save` / `memory_forget` call returns to the model. */
export type MemoryToolResult =
  | {
      type: typeof MEMORY_TOOL_RESULT_TYPE;
      ok: true;
      action: MemoryToolAction;
      memory: MemoryToolResultMemory;
      // What undoing this exact change requires, or null when there is nothing
      // to undo (an unchanged save). Absent on legacy stored results.
      undo: MemoryToolUndo | null;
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
