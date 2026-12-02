import {
  purgeOldExtractionCalls,
  purgeSoftDeletedMemories,
  scheduleDueMemoryExtractions,
} from "../../modules/memory/extraction/sweep";
import { toErrorCode } from "../../modules/memory/extraction/run";
import { logger } from "../../shared/logger";

/**
 * How often due threads are queued for automatic memory extraction. A thread is
 * due after ten idle minutes, so a few minutes of sweep delay is invisible.
 */
export const MEMORY_EXTRACTION_SCHEDULE_INTERVAL_MS = 2 * 60 * 1000;

export type MemoryExtractionTickDeps = {
  schedule: (now: Date) => Promise<number>;
  purgeMemories: (now: Date) => Promise<number>;
  purgeCalls: (now: Date) => Promise<number>;
};

/**
 * One tick: queue due threads, then run both purges. Each step is isolated, so
 * a failed purge never stops the sweep and the other way round. Only codes are
 * logged, never content.
 */
export async function runMemoryExtractionTick(
  now: Date = new Date(),
  deps: Partial<MemoryExtractionTickDeps> = {},
): Promise<void> {
  const steps: Array<[string, (now: Date) => Promise<number>]> = [
    ["schedule", deps.schedule ?? scheduleDueMemoryExtractions],
    [
      "purge soft-deleted memories",
      deps.purgeMemories ?? purgeSoftDeletedMemories,
    ],
    ["purge extraction calls", deps.purgeCalls ?? purgeOldExtractionCalls],
  ];
  for (const [name, step] of steps) {
    try {
      const count = await step(now);
      if (count > 0) {
        logger.info("Memory extraction upkeep", { step: name, count });
      }
    } catch (error) {
      logger.error("Memory extraction upkeep failed", {
        step: name,
        code: toErrorCode(error),
      });
    }
  }
}
