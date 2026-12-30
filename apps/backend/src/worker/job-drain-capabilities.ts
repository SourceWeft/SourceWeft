/**
 * What happens to a job still running when the drain limit passes:
 * chat-turn  — interrupted through the chat runner (fails with a restart error)
 * rerunnable — returned to the head of the queue; another worker runs it again
 * run-once   — left alone; ends with the process (stall handling takes over)
 */
export type DrainCapability = "chat-turn" | "rerunnable" | "run-once";

const DRAIN_CAPABILITIES: Record<string, DrainCapability> = {
  "thread-chat-run": "chat-turn",
  // Sending has no idempotency key; rerunning it could send a user two emails.
  "welcome-email": "run-once",
  // Being re-run means different things per job: most start over or resume from
  // their own checkpoint; the lease-based jobs (mcp-readme-fetch,
  // mcp-stdio-validate) claim nothing until the old lease lapses; connector-sync
  // holds a database session lock until the old process has exited, so a re-run
  // that starts before that exit fails its attempt and is retried by the queue's
  // own backoff.
  "connector-sync": "rerunnable",
  "source-parse": "rerunnable",
  "source-parse-poll": "rerunnable",
  "sync-model-pricing": "rerunnable",
  "reconcile-provider-cost": "rerunnable",
  "thread-title-generate": "rerunnable",
  "memory-tidy": "rerunnable",
  "source-guide-generate": "rerunnable",
  "study-generate": "rerunnable",
  "table-generate": "rerunnable",
  "source-research": "rerunnable",
  "skill-overview-generate": "rerunnable",
  "mcp-readme-fetch": "rerunnable",
  "mcp-overview-generate": "rerunnable",
  "mcp-stdio-validate": "rerunnable",
  "mcp-summary-translation": "rerunnable",
  "skill-registry-ingest": "rerunnable",
};

/** Declared capability, or "run-once" for a job name with no declaration. */
export function drainCapabilityOf(jobName: string): DrainCapability {
  // Object.hasOwn so inherited names (constructor, toString) are not declarations.
  if (!Object.hasOwn(DRAIN_CAPABILITIES, jobName)) {
    return "run-once";
  }
  return DRAIN_CAPABILITIES[jobName] ?? "run-once";
}

/** The names in `jobNames` that have no declaration. */
export function undeclaredDrainJobNames(jobNames: readonly string[]): string[] {
  return jobNames.filter((jobName) => !Object.hasOwn(DRAIN_CAPABILITIES, jobName));
}
