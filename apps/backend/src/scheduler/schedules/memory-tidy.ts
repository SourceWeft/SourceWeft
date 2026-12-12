import {
  purgeSoftDeletedMemories,
  scheduleDueMemoryTidies,
} from "../../modules/memory/tidy/sweep";
import { toErrorCode } from "../../modules/memory/tidy/run";
import { logger } from "../../shared/logger";

/**
 * How often due units are queued for a background memory tidy. A unit is due at
 * most once a day, so a half-hour sweep cadence is plenty.
 */
export const MEMORY_TIDY_SCHEDULE_INTERVAL_MS = 30 * 60 * 1000;

export type MemoryTidyTickDeps = {
  schedule: (now: Date) => Promise<number>;
  purgeMemories: (now: Date) => Promise<number>;
};

/**
 * One tick: queue due units, then purge long-soft-deleted memories. Each step
 * is isolated, so a failed purge never stops the sweep and the other way round.
 * Only codes are logged, never content.
 */
export async function runMemoryTidyTick(
  now: Date = new Date(),
  deps: Partial<MemoryTidyTickDeps> = {},
): Promise<void> {
  const steps: Array<[string, (now: Date) => Promise<number>]> = [
    ["schedule", deps.schedule ?? scheduleDueMemoryTidies],
    [
      "purge soft-deleted memories",
      deps.purgeMemories ?? purgeSoftDeletedMemories,
    ],
  ];
  for (const [name, step] of steps) {
    try {
      const count = await step(now);
      if (count > 0) {
        logger.info("Memory tidy upkeep", { step: name, count });
      }
    } catch (error) {
      logger.error("Memory tidy upkeep failed", {
        step: name,
        code: toErrorCode(error),
      });
    }
  }
}
