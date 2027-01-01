# worker

Purpose of this directory:

- Consume queued jobs.
- Execute async or heavy tasks outside API request lifecycle.
- Update job status and events.

`main.ts` is the worker entry point.

## Layout

- `deliverable-host/` — the generic deliverable pipeline host: stage runner
  (budget/retry/checkpoint), model-usage metering, host context assembly
  (model gateway + storage + audio + sandbox sessions), the orchestrator
  (`host.ts`) and manifest-driven pipeline discovery (`registry.ts`).
  Capability packages declare `runtime.pipeline` on a tool contribution and
  export `createDeliverablePipelines`; the host registers their job names on
  the deliverables queue (registry falls back to its builtin module map when
  manifest discovery is unavailable). Adding a deliverable capability
  requires no worker changes beyond one literal entry in the registry's
  builtin module map (a tsup bundling constraint).
- `processors/` — per-job-type processors for the primary queue only; no
  per-capability files live on the worker side.
- `job-isolation.ts` — per-job async context + error normalization shared by
  both queues.
- `drain-controller.ts` — holds the shutdown drain state (running, draining,
  expired) and its deadline.
- `job-drain-capabilities.ts` — declares what each job type does when the
  drain limit passes: interrupted, returned to the queue, or left to end on
  its own.
- `drain-job.ts` — tracks which jobs are currently running and returns the
  rerunnable ones to the queue at the limit.

## Shutdown

On SIGTERM/SIGINT the worker stops taking new jobs and lets running jobs
continue, exiting at once if they all finish first. If nothing is running but
the queue connections cannot close (for example Redis is unreachable), the
worker exits within 30 seconds rather than waiting out the whole limit.
Otherwise it waits up to `WORKER_SHUTDOWN_DRAIN_SECONDS` (default 5 seconds). At
that limit: chat replies still running are interrupted and fail with a restart
error the user can retry; other interruptible jobs are returned to the head of
the queue for another worker to pick up at once; a job declared run-once (such
as the welcome email) is left alone and ends with the process. A new job type in
the primary or skill-ingest processor map must be declared in
`job-drain-capabilities.ts`, or the worker refuses to start; deliverable
pipelines come from the registry, are not checked, and default to run-once.
