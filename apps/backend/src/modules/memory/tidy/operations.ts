/**
 * The pure validation between the tidy model's advisory answer and the database
 * writes. The model is never trusted: a target it was not shown, a cross-scope
 * merge, a removal whose survivor is also being removed, a credential, or an
 * over-limit rewrite are all dropped here, in code, before `apply.ts` touches a
 * row. This module does no IO, so every rule is unit tested on its own.
 */
import { z } from "zod";
import type { MemoryScope } from "@sourceweft/contracts/memory";
import { containsSensitiveContent } from "../sensitive";
import { exceedsMemoryContentMax } from "../limits";
import { normalizeMemoryContent } from "../normalize";

/** A normalised operation the model proposed: rewrite a kept memory, or merge a duplicate away. */
export type TidyOperation =
  | { op: "update"; id: string; content: string }
  | { op: "remove"; id: string; keptId: string };

/** A tidyable memory as shown to the model: its id, scope and current content. */
export type TidyInputMemory = {
  id: string;
  scope: MemoryScope;
  content: string;
};

export type TidyPlanUpdate = {
  id: string;
  scope: MemoryScope;
  content: string;
};
export type TidyPlanRemove = {
  id: string;
  scope: MemoryScope;
  keptId: string;
};

/** The validated writes a tidy run will attempt, and how many operations were dropped. */
export type TidyPlan = {
  updates: TidyPlanUpdate[];
  removes: TidyPlanRemove[];
  dropped: number;
};

/**
 * The strict structured-output schema. Every object is closed and names all its
 * properties as required so the gateway's strict `json_schema` mode accepts it.
 * `content` and `keptId` are always present — the empty string for the op that
 * does not use them — because strict mode rejects optional properties; the real
 * update/remove split is enforced in {@link parseTidyOperations}.
 */
export const TIDY_OPERATIONS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["operations"],
  properties: {
    operations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["op", "id", "content", "keptId"],
        properties: {
          op: {
            type: "string",
            enum: ["update", "remove"],
            description:
              "update to rewrite a kept memory; remove to merge a duplicate or superseded memory away.",
          },
          id: {
            type: "string",
            description: "The id of the memory this operation acts on.",
          },
          content: {
            type: "string",
            description:
              "For update, the rewritten memory in the SAME language as the original. For remove, the empty string.",
          },
          keptId: {
            type: "string",
            description:
              "For remove, the id of the memory that survives and now covers the removed one. For update, the empty string.",
          },
        },
      },
    },
  },
} as const;

const rawOperationSchema = z.object({
  op: z.enum(["update", "remove"]),
  id: z.string(),
  content: z.string(),
  keptId: z.string(),
});

const rawResultSchema = z.object({
  operations: z.array(rawOperationSchema),
});

/** Thrown when the model's structured answer cannot be parsed. Retryable. */
export class TidyParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TidyParseError";
  }
}

/**
 * Validate the model's answer structurally and normalise it to the operation
 * union. An update with no id, or a remove missing its id or `keptId`, is
 * dropped; the targets, scopes and content are not trusted here —
 * {@link planTidyOperations} re-checks all of that against the real input.
 */
export function parseTidyOperations(raw: unknown): TidyOperation[] {
  const parsed = rawResultSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TidyParseError(
      "memory tidy returned an unparseable structured output",
    );
  }
  const operations: TidyOperation[] = [];
  for (const operation of parsed.data.operations) {
    const id = operation.id.trim();
    if (id.length === 0) continue;
    if (operation.op === "update") {
      operations.push({ op: "update", id, content: operation.content });
    } else {
      const keptId = operation.keptId.trim();
      if (keptId.length === 0) continue;
      operations.push({ op: "remove", id, keptId });
    }
  }
  return operations;
}

/** Trim and strip NUL (`\u0000`), which Postgres text cannot store. */
export function sanitizeTidyContent(raw: string): string {
  return raw.split("\u0000").join("").trim();
}

/**
 * Turn the model's operations into the writes a tidy will attempt, enforcing
 * every rule the spec binds:
 *
 * - ids (and `keptId`) must name a memory in the input;
 * - a remove's survivor must be in the same scope, must not be the removed
 *   memory itself, and must not itself be removed this round (no merging into
 *   something that is also going away);
 * - an update's content must be non-empty after sanitising, within the per-item
 *   length cap, free of credentials, and actually different from what is stored;
 * - a memory may be removed at most once, and a memory being removed is never
 *   also rewritten.
 *
 * Nothing is added — the tidy only merges and removes. Operation order from the
 * model is irrelevant: the removed set is computed first so a survivor that is
 * also a removal target is rejected regardless of order.
 */
export function planTidyOperations(
  input: TidyInputMemory[],
  operations: TidyOperation[],
): TidyPlan {
  const byId = new Map(input.map((memory) => [memory.id, memory]));

  // Pass 1: every structurally valid remove, so a survivor that is itself being
  // removed can be rejected no matter the order the model returned them.
  const removalTargets = new Set<string>();
  for (const operation of operations) {
    if (operation.op !== "remove") continue;
    const target = byId.get(operation.id);
    const survivor = byId.get(operation.keptId);
    if (!target || !survivor) continue;
    if (operation.keptId === operation.id) continue;
    if (survivor.scope !== target.scope) continue;
    removalTargets.add(operation.id);
  }

  // Pass 2: the rewrites. An update whose content fails the bars (empty, too
  // long, a credential) is both dropped AND recorded in `failedUpdateTargets`,
  // so a removal that relies on that rewrite to carry the merged memory is
  // dropped too — losing the rewrite could lose the removed memory's content. A
  // "no change" update is dropped WITHOUT that mark: the survivor already says
  // it, so a removal into it is still safe. A rewrite of a row that is itself
  // being removed is moot.
  const updates: TidyPlanUpdate[] = [];
  const updated = new Set<string>();
  const failedUpdateTargets = new Set<string>();
  for (const operation of operations) {
    if (operation.op !== "update") continue;
    const target = byId.get(operation.id);
    if (!target) continue;
    if (removalTargets.has(operation.id)) continue; // it is going away
    if (updated.has(operation.id)) continue; // one rewrite per memory
    const content = sanitizeTidyContent(operation.content);
    const normalized = normalizeMemoryContent(content);
    if (
      normalized.length === 0 ||
      exceedsMemoryContentMax(content) ||
      containsSensitiveContent(content)
    ) {
      failedUpdateTargets.add(operation.id);
      continue;
    }
    if (normalizeMemoryContent(target.content) === normalized) continue; // no change
    updated.add(operation.id);
    updates.push({ id: operation.id, scope: target.scope, content });
  }

  // Pass 3: the removes. Drop a removal whose survivor is also being removed, or
  // whose survivor's rewrite was dropped for a content reason.
  const removes: TidyPlanRemove[] = [];
  const removed = new Set<string>();
  for (const operation of operations) {
    if (operation.op !== "remove") continue;
    const target = byId.get(operation.id);
    const survivor = byId.get(operation.keptId);
    if (!target || !survivor) continue;
    if (operation.keptId === operation.id) continue;
    if (survivor.scope !== target.scope) continue;
    if (removalTargets.has(operation.keptId)) continue;
    if (failedUpdateTargets.has(operation.keptId)) continue;
    if (removed.has(operation.id)) continue; // already removing it
    removed.add(operation.id);
    removes.push({
      id: operation.id,
      scope: target.scope,
      keptId: operation.keptId,
    });
  }

  return {
    updates,
    removes,
    dropped: operations.length - updates.length - removes.length,
  };
}

/** The live row state a tidy write re-reads under the lock before touching it. */
export type TidyRowState = {
  updatedAt: Date;
  deletedAt: Date | null;
  locked: boolean;
  fromByok: boolean;
};

/**
 * Whether a planned write may still be applied to a memory. The row must still
 * be live, unlocked and not BYOK-derived (those are never modified), and its
 * `updatedAt` must match the value read when the input snapshot was taken: any
 * change, removal or lock since then means a concurrent write got there first,
 * so the operation is skipped.
 */
export function canApplyTidyToRow(
  snapshotUpdatedAt: Date,
  current: TidyRowState | null | undefined,
): boolean {
  if (!current) return false;
  if (current.deletedAt !== null) return false;
  if (current.locked) return false;
  if (current.fromByok) return false;
  return current.updatedAt.getTime() === snapshotUpdatedAt.getTime();
}
