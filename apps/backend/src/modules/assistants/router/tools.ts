/**
 * The Router's own tools: decide every event in its batch
 * (`create_ticket`/`route_to_ticket`/`ignore`), talk to the shared feed
 * (`say`), and look something up (`recall`).
 *
 * Every tool body is wrapped in `guarded`: nothing it does is ever allowed
 * to throw past the tool call, including a business-rule refusal (an id
 * outside the batch, another assistant's ticket, an already-decided
 * trigger). A thrown error from inside a tool call is a known way to take
 * down the whole turn — and the API process — under the LangChain v3 stream
 * (see memory: v3-tool-error-process-crash), so every failure here comes
 * back as an ordinary tool result the model can read and act on instead.
 */
import { randomUUID } from "node:crypto";
import { tool } from "langchain";
import { z } from "zod";
import { db } from "@sourceweft/db";
import type { OriginTurnContext } from "../../threads/agent/origin-providers";
import { deterministicId } from "../../agent-tasks/runs";
import { logger } from "../../../shared/logger";
import { turnSetupError } from "../errors";
import { ASSISTANT_LIMITS } from "../limits";
import { assistantPorts, type AssistantPorts } from "../ports";
import {
  countReportReroutesSinceMemberInput,
  findAssistantRow,
  findFeedItemRowsByIdPrefix,
  findScopedTicketRow,
  findTicketRow,
  findTicketRowsByIdPrefix,
  findTriggerRowsByIdPrefix,
  findTriggerRowsByIds,
  findTriggerRowsRoutedToTicket,
  insertDecisionRow,
  insertFeedItemRow,
  insertTicketRow,
  listInEvalTriggerRows,
  markTriggersDecidedRows,
  type AssistantTicketRow,
  type AssistantTriggerRow,
  type AssistantTx,
} from "../repository";

export type RouterToolsContext = OriginTurnContext & {
  assistantId: string;
  batchKey: string;
  batchTriggerIds: string[];
};

export type RouterToolError = {
  type: "assistant_router_tool_error";
  code: string;
  message: string;
};

function toolError(code: string, message: string): RouterToolError {
  return { type: "assistant_router_tool_error", code, message };
}

export function isRouterToolError(value: unknown): value is RouterToolError {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "assistant_router_tool_error"
  );
}

/** What the model reads when a tool body throws. Fixed on purpose: a raw
 * database or driver message is logged, never shown to the model. */
export const ROUTER_TOOL_FAILED_MESSAGE =
  "The tool failed and nothing was saved. Try it once more; if it fails again, leave these events undecided and say so in your final summary.";

/**
 * Runs one Router tool body, turning any thrown error into a tool-error
 * result rather than letting it propagate — see the file header. Business
 * refusals do not throw at all (they `return toolError(...)` directly), so
 * this is really only a backstop for the unexpected (a DB error, say).
 */
export async function guarded<T>(
  toolName: string,
  run: () => Promise<T | RouterToolError>,
): Promise<T | RouterToolError> {
  try {
    return await run();
  } catch (error) {
    logger.error("Router tool failed", {
      toolName,
      error: error instanceof Error ? error.message : String(error),
    });
    return toolError("ROUTER_TOOL_FAILED", ROUTER_TOOL_FAILED_MESSAGE);
  }
}

function outsideBatchError(ids: readonly string[]): RouterToolError {
  return toolError(
    "TRIGGER_NOT_IN_BATCH",
    `Not in this batch: ${ids.join(", ")}. Only triggerIds from this batch (see the <assistant-trigger> ids) can be acted on.`,
  );
}

/** `triggerIds` validated against the batch, then loaded and checked to
 * still be `in_eval` (not already decided by an earlier call this run). */
async function loadBatchTriggers(
  ctx: RouterToolsContext,
  triggerIds: readonly string[],
): Promise<AssistantTriggerRow[] | RouterToolError> {
  const batchSet = new Set(ctx.batchTriggerIds);
  const outside = triggerIds.filter((id) => !batchSet.has(id));
  if (outside.length > 0) return outsideBatchError(outside);

  const rows = await findTriggerRowsByIds({
    ids: [...triggerIds],
    teamId: ctx.teamId,
    workspaceId: ctx.workspaceId,
    assistantId: ctx.assistantId,
  });
  const found = new Set(rows.map((row) => row.id));
  const missing = triggerIds.filter((id) => !found.has(id));
  if (missing.length > 0) return outsideBatchError(missing);

  const alreadyDecided = rows.filter((row) => row.status !== "in_eval");
  if (alreadyDecided.length > 0) {
    return toolError(
      "TRIGGER_ALREADY_DECIDED",
      `Already decided this run: ${alreadyDecided.map((row) => row.id).join(", ")}.`,
    );
  }
  return rows;
}

/** A ticket id scoped to this assistant — another assistant's ticket (or an
 * unknown id) resolves to the same "not found" refusal. */
async function loadOwnTicket(
  ctx: RouterToolsContext,
  ticketId: string,
): Promise<AssistantTicketRow | RouterToolError> {
  const ticket = await findTicketRow({
    ticketId,
    assistantId: ctx.assistantId,
  });
  if (!ticket) {
    return toolError(
      "TICKET_NOT_FOUND",
      `No ticket '${ticketId}' for this assistant.`,
    );
  }
  return ticket;
}

/**
 * Thrown inside a tool's `db.transaction` (never past it) when
 * `markTriggersDecidedRows` updates fewer rows than were asked for — a
 * trigger a concurrent call already decided under this exact batch key, a
 * narrower race than `loadBatchTriggers`'s own `status === 'in_eval'`
 * check already closes most of. Rolls the transaction back; the catching
 * tool returns a tool error, never a partial write.
 */
class DecisionCountMismatchError extends Error {}

/** `markTriggersDecidedRows`, rolled back (via throw) if it did not update
 * every trigger asked for. */
async function markDecidedOrMismatch(
  tx: AssistantTx,
  ctx: RouterToolsContext,
  triggers: readonly AssistantTriggerRow[],
  routedTicketId: string | null,
): Promise<void> {
  const updated = await markTriggersDecidedRows(tx, {
    ids: triggers.map((trigger) => trigger.id),
    teamId: ctx.teamId,
    workspaceId: ctx.workspaceId,
    assistantId: ctx.assistantId,
    routerBatchKey: ctx.batchKey,
    routedTicketId,
  });
  if (updated.length !== triggers.length) {
    throw new DecisionCountMismatchError();
  }
}

/**
 * Why `route_to_ticket` will not route these events to `ticket`, or null
 * when it may. Each refusal is an ordinary tool result that decides
 * nothing (the events stay the Router's to decide) and says what to do
 * instead:
 *
 * - an ended ticket takes no more events: `create_ticket`;
 * - another member's events would bill this ticket's payer for them:
 *   `create_ticket` for that member (no cross-payer billing);
 * - a ticket waiting for a person (`waiting_person`, which includes a
 *   blocked one) restarts only on a member's input, so a report or any
 *   other non-member event is refused: `ignore` it, and `say` to the payer;
 * - a ticket's own report sent back for rework once it already was
 *   `reworkWithoutMemberMax` times since a member last wrote: the same.
 *   This bounds the report → rework → report loop a Router can otherwise
 *   run on its own, billed to the payer each time.
 */
async function routeRefusal(
  tx: AssistantTx,
  ctx: RouterToolsContext,
  ticket: AssistantTicketRow,
  triggers: readonly AssistantTriggerRow[],
): Promise<RouterToolError | null> {
  if (ticket.stage === "ended") {
    return toolError(
      "TICKET_ENDED",
      `Ticket '${ticket.id}' has ended and takes no more events. Nothing was routed. Use create_ticket for these events instead (or ignore them if nothing needs doing).`,
    );
  }

  const otherPayer = triggers.filter(
    (trigger) => trigger.payerUserId !== ticket.payerUserId,
  );
  if (otherPayer.length > 0) {
    return toolError(
      "TICKET_PAYER_MISMATCH",
      `Ticket '${ticket.id}' is paid for by a different member than ${otherPayer.map((trigger) => trigger.id).join(", ")}. Nothing was routed: one member's events are never billed to another member's ticket. Use create_ticket for this member instead.`,
    );
  }

  const nonMember = triggers.filter(
    (trigger) => trigger.sourceKind !== "member_message",
  );
  if (ticket.stage === "waiting_person" && nonMember.length > 0) {
    const state =
      ticket.outcome === "blocked" ? "blocked" : "waiting for a person";
    return toolError(
      "TICKET_WAITING_FOR_PERSON",
      `Ticket '${ticket.id}' is ${state}; only a member's message can restart it. Nothing was routed. ignore ${nonMember.map((trigger) => trigger.id).join(", ")}, and use say to tell the payer if they need to know.`,
    );
  }

  const ownReports = triggers.filter(
    (trigger) =>
      trigger.sourceKind === "worker_report" && trigger.ticketId === ticket.id,
  );
  const memberInput = triggers.some(
    (trigger) => trigger.sourceKind === "member_message",
  );
  if (ownReports.length > 0 && !memberInput) {
    const max = ASSISTANT_LIMITS.reworkWithoutMemberMax;
    const already = await countReportReroutesSinceMemberInput(tx, {
      assistantId: ctx.assistantId,
      teamId: ctx.teamId,
      workspaceId: ctx.workspaceId,
      ticketId: ticket.id,
    });
    if (already + ownReports.length > max) {
      return toolError(
        "TICKET_REWORK_LIMIT_REACHED",
        `Ticket '${ticket.id}' was already sent back for rework ${already} time(s) since a member last wrote, the most allowed (${max}). Nothing was routed. ignore ${ownReports.map((trigger) => trigger.id).join(", ")}, and use say to tell the payer what is still missing so they can decide. Do not write the deliverable yourself.`,
      );
    }
  }
  return null;
}

/** On every field a member or a worker reads, so the rule sits where the
 * model fills them in: recent feed and related tickets in another language
 * must not decide it. */
const MEMBER_LANGUAGE_NOTE =
  "In the language of the member's message it is about, even when the recent feed or related tickets are in another language.";

const createTicketSchema = z.object({
  title: z.string().trim().min(1).max(120).describe(MEMBER_LANGUAGE_NOTE),
  goal: z.string().trim().min(1).max(2000).describe(MEMBER_LANGUAGE_NOTE),
  triggerIds: z.array(z.string().min(1)).min(1),
});

const routeToTicketSchema = z.object({
  ticketId: z.string().min(1),
  triggerIds: z.array(z.string().min(1)).min(1),
  note: z.string().trim().max(2000).optional().describe(MEMBER_LANGUAGE_NOTE),
});

const ignoreSchema = z.object({
  triggerIds: z.array(z.string().min(1)).min(1),
  reason: z.string().trim().min(1).max(200),
});

const saySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(ASSISTANT_LIMITS.routerSayMaxChars)
    .describe(MEMBER_LANGUAGE_NOTE),
  replyToTriggerId: z.string().min(1).optional(),
});

const recallSchema = z.object({
  id: z.string().min(1),
});

/**
 * Resolves a plain `OriginTurnContext` into what `createRouterTools` needs.
 *
 * `hostContext` carries only `assistantId` and `batchKey` (per the binding
 * controller contract: `hostContext` is capped at 1 KB, and a batch of 20
 * trigger ids alone would already be ~780 bytes of it). `batchTriggerIds`
 * is *not* read from `hostContext` — it is loaded from the database: every
 * trigger this assistant still has `in_eval` under `batchKey`, scoped to
 * tenant and assistant (`listInEvalTriggerRows`). Finding none is treated
 * as a setup failure, not an empty batch: a batch key with nothing left
 * `in_eval` under it means the key is stale, foreign, or the batch was
 * already fully reconciled, and starting a Router turn with an empty tool
 * roster context would be silently useless rather than explicitly wrong.
 *
 * Throws when `hostContext` is missing either field, the assistant does not
 * exist, or no `in_eval` triggers are found — but this runs once, at turn
 * *setup*, before the model ever sees a tool: throwing here means the turn
 * never starts, which is the right failure mode (contrast with the tools
 * themselves in this file, which must never throw once the turn is
 * running).
 *
 * Deliberately not checked here: whether `assistant.current_router_batch_key`
 * equals `batchKey`. The dispatch tick (`dispatch.ts`) writes that column
 * only after `startTurn` returns, so a worker can begin this turn before it
 * is written; the batch's own `in_eval` rows under `batchKey` are what tie
 * the turn to its batch.
 */
export async function resolveRouterToolsContext(
  ctx: OriginTurnContext,
): Promise<RouterToolsContext & { payerUserId: string | null }> {
  const assistantId = ctx.hostContext.assistantId;
  const batchKey = ctx.hostContext.batchKey;
  if (!assistantId || !batchKey) {
    throw turnSetupError(
      "The Router turn's hostContext is missing assistantId or batchKey.",
    );
  }
  const assistant = await findAssistantRow({
    workspaceId: ctx.workspaceId,
    teamId: ctx.teamId,
  });
  if (!assistant || assistant.id !== assistantId) {
    throw turnSetupError(`No assistant '${assistantId}' in this workspace.`);
  }
  const inEvalRows = await listInEvalTriggerRows({
    assistantId,
    teamId: ctx.teamId,
    workspaceId: ctx.workspaceId,
    routerBatchKey: batchKey,
  });
  if (inEvalRows.length === 0) {
    throw turnSetupError(
      `No in_eval triggers found for batch '${batchKey}' (assistant '${assistantId}').`,
    );
  }
  return {
    ...ctx,
    assistantId,
    batchKey,
    batchTriggerIds: inEvalRows.map((row) => row.id),
    // A batch holds one payer's events only (`router/batch.ts`).
    payerUserId: inEvalRows[0]?.payerUserId ?? null,
  };
}

/**
 * Builds the Router's tool roster for one batch. `ports` defaults to the
 * production wiring; tests (and Task 7, until it has its own reason not to)
 * pass the fixture's fake ports instead, the same pattern `AssistantService`
 * uses.
 */
export function createRouterTools(
  ctx: RouterToolsContext,
  ports: AssistantPorts = assistantPorts,
) {
  const createTicket = tool(
    async (args: z.infer<typeof createTicketSchema>) =>
      guarded("create_ticket", async () => {
        const triggers = await loadBatchTriggers(ctx, args.triggerIds);
        if (isRouterToolError(triggers)) return triggers;

        const payerUserId = triggers[0]!.payerUserId;
        if (
          !payerUserId ||
          triggers.some((t) => t.payerUserId !== payerUserId)
        ) {
          return toolError(
            "TRIGGER_PAYER_MISMATCH",
            "These triggers do not share one payer; create_ticket needs triggers from a single payer's batch.",
          );
        }

        const ticketId = randomUUID();
        const now = new Date();
        const workerThreadId = deterministicId(
          "assistant-ticket-thread",
          ticketId,
        );
        try {
          await db.transaction(async (tx) => {
            await insertTicketRow(tx, {
              id: ticketId,
              teamId: ctx.teamId,
              workspaceId: ctx.workspaceId,
              assistantId: ctx.assistantId,
              workerThreadId,
              title: args.title,
              goal: args.goal,
              payerUserId,
              creditCap: ASSISTANT_LIMITS.ticketCreditCapDefault,
              now,
            });
            for (const trigger of triggers) {
              await insertDecisionRow(tx, {
                id: deterministicId(
                  "assistant-decision",
                  trigger.id,
                  ctx.batchKey,
                ),
                teamId: ctx.teamId,
                workspaceId: ctx.workspaceId,
                assistantId: ctx.assistantId,
                triggerId: trigger.id,
                routerBatchKey: ctx.batchKey,
                action: "create_ticket",
                ticketId,
              });
            }
            await markDecidedOrMismatch(tx, ctx, triggers, ticketId);
            await insertFeedItemRow(tx, {
              id: deterministicId("assistant-feed-ticket-created", ticketId),
              teamId: ctx.teamId,
              workspaceId: ctx.workspaceId,
              assistantId: ctx.assistantId,
              kind: "ticket_update",
              ticketEvent: "created",
              text: args.title,
              ticketId,
            });
          });
        } catch (error) {
          if (error instanceof DecisionCountMismatchError) {
            return toolError(
              "TRIGGER_ALREADY_DECIDED",
              "One or more triggers were already decided under this batch; nothing was written.",
            );
          }
          throw error;
        }
        return { ticketId };
      }),
    {
      name: "create_ticket",
      description:
        "Create a new ticket from one or more events in this batch and assign it a worker. triggerIds must all be from this batch and share one payer.",
      schema: createTicketSchema,
    },
  );

  const routeToTicket = tool(
    async (args: z.infer<typeof routeToTicketSchema>) =>
      guarded("route_to_ticket", async () => {
        const found = await loadOwnTicket(ctx, args.ticketId);
        if (isRouterToolError(found)) return found;
        const triggers = await loadBatchTriggers(ctx, args.triggerIds);
        if (isRouterToolError(triggers)) return triggers;

        try {
          return await db.transaction(async (tx) => {
            // Re-read under a lock: a close or a report landing in between
            // must not slip an event past the rules below.
            const ticket = await findScopedTicketRow(
              {
                assistantId: ctx.assistantId,
                teamId: ctx.teamId,
                workspaceId: ctx.workspaceId,
                ticketId: found.id,
              },
              tx,
              { forUpdate: true },
            );
            if (!ticket) {
              return toolError(
                "TICKET_NOT_FOUND",
                `No ticket '${found.id}' for this assistant.`,
              );
            }
            const refusal = await routeRefusal(tx, ctx, ticket, triggers);
            if (refusal) return refusal;

            for (const trigger of triggers) {
              await insertDecisionRow(tx, {
                id: deterministicId(
                  "assistant-decision",
                  trigger.id,
                  ctx.batchKey,
                ),
                teamId: ctx.teamId,
                workspaceId: ctx.workspaceId,
                assistantId: ctx.assistantId,
                triggerId: trigger.id,
                routerBatchKey: ctx.batchKey,
                action: "route_to_ticket",
                ticketId: ticket.id,
                reason: args.note ?? null,
              });
            }
            await markDecidedOrMismatch(tx, ctx, triggers, ticket.id);
            return { ticketId: ticket.id };
          });
        } catch (error) {
          if (error instanceof DecisionCountMismatchError) {
            return toolError(
              "TRIGGER_ALREADY_DECIDED",
              "One or more triggers were already decided under this batch; nothing was written.",
            );
          }
          throw error;
        }
      }),
    {
      name: "route_to_ticket",
      description:
        "Route one or more events in this batch to an existing ticket, with a short note for whoever works it; the worker receives the note as your instruction for this delivery. Routing a worker_report back to its own ticket asks for rework. triggerIds must all be from this batch and paid for by the ticket's payer; ticketId must belong to this assistant and not be ended.",
      schema: routeToTicketSchema,
    },
  );

  const ignore = tool(
    async (args: z.infer<typeof ignoreSchema>) =>
      guarded("ignore", async () => {
        const triggers = await loadBatchTriggers(ctx, args.triggerIds);
        if (isRouterToolError(triggers)) return triggers;

        try {
          await db.transaction(async (tx) => {
            for (const trigger of triggers) {
              await insertDecisionRow(tx, {
                id: deterministicId(
                  "assistant-decision",
                  trigger.id,
                  ctx.batchKey,
                ),
                teamId: ctx.teamId,
                workspaceId: ctx.workspaceId,
                assistantId: ctx.assistantId,
                triggerId: trigger.id,
                routerBatchKey: ctx.batchKey,
                action: "ignore",
                reason: args.reason,
              });
            }
            await markDecidedOrMismatch(tx, ctx, triggers, null);
          });
        } catch (error) {
          if (error instanceof DecisionCountMismatchError) {
            return toolError(
              "TRIGGER_ALREADY_DECIDED",
              "One or more triggers were already decided under this batch; nothing was written.",
            );
          }
          throw error;
        }
        return { ignored: triggers.length };
      }),
    {
      name: "ignore",
      description:
        "Decide one or more events in this batch need no ticket and no reply. A reason is required.",
      schema: ignoreSchema,
    },
  );

  const say = tool(
    async (args: z.infer<typeof saySchema>) =>
      guarded("say", async () => {
        let replyTrigger: AssistantTriggerRow | null = null;
        if (args.replyToTriggerId) {
          if (!ctx.batchTriggerIds.includes(args.replyToTriggerId)) {
            return outsideBatchError([args.replyToTriggerId]);
          }
          const rows = await findTriggerRowsByIds({
            ids: [args.replyToTriggerId],
            teamId: ctx.teamId,
            workspaceId: ctx.workspaceId,
            assistantId: ctx.assistantId,
          });
          replyTrigger = rows[0] ?? null;
          if (!replyTrigger) return outsideBatchError([args.replyToTriggerId]);
        }

        const feedId = deterministicId(
          "assistant-feed-router-say",
          ctx.batchKey,
          randomUUID(),
        );
        await db.transaction(async (tx) =>
          insertFeedItemRow(tx, {
            id: feedId,
            teamId: ctx.teamId,
            workspaceId: ctx.workspaceId,
            assistantId: ctx.assistantId,
            kind: "router_message",
            text: args.text,
            triggerId: replyTrigger?.id ?? null,
          }),
        );

        if (
          replyTrigger &&
          replyTrigger.sourceKind === "member_message" &&
          replyTrigger.authorUserId
        ) {
          await ports.notify({
            kind: "assistant_reply",
            teamId: ctx.teamId,
            userId: replyTrigger.authorUserId,
            email: false,
            ref: { kind: "assistant_feed_item", id: feedId },
            payload: { assistantId: ctx.assistantId },
          });
        }

        return { ok: true as const };
      }),
    {
      name: "say",
      description:
        "Write one short message (at most 100 words) to the assistant's shared feed. Optionally reply to one event from this batch — if it is a member message, its author is notified.",
      schema: saySchema,
    },
  );

  const recall = tool(
    async (args: z.infer<typeof recallSchema>) =>
      guarded("recall", async () => recallById(ctx, args.id)),
    {
      name: "recall",
      description:
        "Look up a ticket, event, or feed item by its id (a prefix is enough), and get its full text plus the ids and one-line summaries of what it is linked to.",
      schema: recallSchema,
    },
  );

  return [createTicket, routeToTicket, ignore, say, recall];
}

const RECALL_CANDIDATE_LIMIT = 5;

type RecallMatch = {
  kind: "ticket" | "trigger" | "feed_item";
  id: string;
  text: string;
  related: Array<{ id: string; summary: string }>;
};

async function recallById(
  ctx: RouterToolsContext,
  idPrefix: string,
): Promise<RecallMatch | RouterToolError> {
  const [tickets, triggers, feedItems] = await Promise.all([
    findTicketRowsByIdPrefix({
      assistantId: ctx.assistantId,
      teamId: ctx.teamId,
      workspaceId: ctx.workspaceId,
      prefix: idPrefix,
      limit: RECALL_CANDIDATE_LIMIT,
    }),
    findTriggerRowsByIdPrefix({
      assistantId: ctx.assistantId,
      teamId: ctx.teamId,
      workspaceId: ctx.workspaceId,
      prefix: idPrefix,
      limit: RECALL_CANDIDATE_LIMIT,
    }),
    findFeedItemRowsByIdPrefix({
      assistantId: ctx.assistantId,
      teamId: ctx.teamId,
      workspaceId: ctx.workspaceId,
      prefix: idPrefix,
      limit: RECALL_CANDIDATE_LIMIT,
    }),
  ]);

  // A member's message is stored twice under one id: its trigger and its
  // feed item (`triggerId` = that id). Count it once, as the trigger, or
  // recalling any member message would always be ambiguous.
  const triggerIds = new Set(triggers.map((trigger) => trigger.id));
  const ownFeedItems = feedItems.filter(
    (item) => !(item.triggerId && triggerIds.has(item.triggerId)),
  );
  const totalMatches = tickets.length + triggers.length + ownFeedItems.length;
  if (totalMatches === 0) {
    return toolError("RECALL_NOT_FOUND", `Nothing matches id '${idPrefix}'.`);
  }
  if (totalMatches > 1) {
    return toolError(
      "RECALL_AMBIGUOUS",
      `'${idPrefix}' matches more than one item. Use a longer, more specific id.`,
    );
  }

  if (tickets.length === 1) {
    const ticket = tickets[0]!;
    const routedTriggers = await findTriggerRowsRoutedToTicket({
      assistantId: ctx.assistantId,
      teamId: ctx.teamId,
      workspaceId: ctx.workspaceId,
      ticketId: ticket.id,
      limit: RECALL_CANDIDATE_LIMIT,
    });
    return {
      kind: "ticket",
      id: ticket.id,
      text: `${ticket.title}\n\n${ticket.goal}`,
      related: routedTriggers.map((trigger) => ({
        id: trigger.id,
        summary: oneLineSummary(trigger.text),
      })),
    };
  }

  if (triggers.length === 1) {
    const trigger = triggers[0]!;
    return {
      kind: "trigger",
      id: trigger.id,
      text: trigger.text,
      related: trigger.routedTicketId
        ? [{ id: trigger.routedTicketId, summary: "routed ticket" }]
        : [],
    };
  }

  const feedItem = ownFeedItems[0]!;
  const related: Array<{ id: string; summary: string }> = [];
  if (feedItem.ticketId)
    related.push({ id: feedItem.ticketId, summary: "ticket" });
  if (feedItem.triggerId)
    related.push({ id: feedItem.triggerId, summary: "trigger" });
  return {
    kind: "feed_item",
    id: feedItem.id,
    text: feedItem.text,
    related,
  };
}

function oneLineSummary(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 200 ? flat : `${flat.slice(0, 200)}…`;
}
