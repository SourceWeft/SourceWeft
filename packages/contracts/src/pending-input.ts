import { z } from "zod";
import { SOURCEWEFT_WEB_RUN_IDEMPOTENCY_PREFIX } from "./jobs";
import { chatMessageImagePartSchema } from "./messages";
import { streamThreadRequestSchema } from "./stream";

/** A given author may have at most this many pending-input items queued at once. */
export const PENDING_INPUT_MAX_PER_AUTHOR = 10;

/** How long an item may stay "starting" before it is treated as stale. */
export const PENDING_INPUT_STARTING_STALE_MS = 60_000;

export const pendingInputStatusSchema = z.enum([
  "pending",
  "starting",
  "started",
  "steered",
  "cancelled",
]);
export type PendingInputStatus = z.infer<typeof pendingInputStatusSchema>;

export const pendingInputNextTurnReasonSchema = z.enum([
  "no_active_run",
  "not_run_owner",
  "run_not_running",
  "run_not_user_chat",
  "uses_command_or_skill",
  "settings_differ",
  "too_large",
  "held",
]);
export type PendingInputNextTurnReason = z.infer<
  typeof pendingInputNextTurnReasonSchema
>;

export const pendingInputDispositionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("steer") }),
  z.object({
    kind: z.literal("next_turn"),
    reason: pendingInputNextTurnReasonSchema,
  }),
]);
export type PendingInputDisposition = z.infer<
  typeof pendingInputDispositionSchema
>;

export const enqueuePendingInputRequestSchema = streamThreadRequestSchema
  .omit({
    mode: true,
    stream: true,
    userMessageId: true,
    assistantMessageId: true,
    toolApprovalResume: true,
    idempotencyKey: true,
  })
  .extend({
    runKey: z.string().startsWith(SOURCEWEFT_WEB_RUN_IDEMPOTENCY_PREFIX),
  });
export type EnqueuePendingInputRequest = z.infer<
  typeof enqueuePendingInputRequestSchema
>;

export const enqueuePendingInputResponseSchema = z.object({
  itemId: z.string(),
  status: pendingInputStatusSchema,
});
export type EnqueuePendingInputResponse = z.infer<
  typeof enqueuePendingInputResponseSchema
>;

export const pendingInputItemSchema = z.object({
  id: z.string(),
  authorUserId: z.string(),
  status: z.enum(["pending", "starting"]),
  createdAt: z.string(),
  content: z.string(),
  imageCount: z.number().int().nonnegative(),
  webPageCount: z.number().int().nonnegative(),
  disposition: pendingInputDispositionSchema,
  holdCode: z.string().nullable(),
});
export type PendingInputItem = z.infer<typeof pendingInputItemSchema>;

export const listPendingInputsResponseSchema = z.object({
  items: z.array(pendingInputItemSchema),
  threadHold: z.literal("awaiting_user_reply").nullable(),
});
export type ListPendingInputsResponse = z.infer<
  typeof listPendingInputsResponseSchema
>;

export const withdrawPendingInputResponseSchema = z.object({
  itemId: z.string(),
  request: enqueuePendingInputRequestSchema
    .omit({ runKey: true, images: true })
    .extend({ imageParts: z.array(chatMessageImagePartSchema) }),
});
export type WithdrawPendingInputResponse = z.infer<
  typeof withdrawPendingInputResponseSchema
>;

export const STEERED_INTO_METADATA_KEY = "steeredInto";

export type SteeredInto = { runId: string; assistantMessageId: string };

const steeredIntoSchema = z.object({
  runId: z.string().min(1),
  assistantMessageId: z.string().min(1),
});

export function readSteeredInto(metadata: unknown): SteeredInto | null {
  if (typeof metadata !== "object" || metadata === null) {
    return null;
  }

  const result = steeredIntoSchema.safeParse(
    (metadata as Record<string, unknown>)[STEERED_INTO_METADATA_KEY],
  );
  return result.success ? result.data : null;
}
