# pending-input

Decides where a chat message sent *while an agent run is already running* should
go. There are two destinations: fold it into the turn that is running now
("steering"), or hold it in a per-thread server queue for the next turn. This
package is pure decision logic — a set of small, deterministic functions over
plain data. It has no dependency on a database, a queue, or the agent framework;
the backend wires it to those through the ports in `src/ports.ts`.

A few terms are used throughout:

- **run** / **turn** — one execution of the agent for a thread. A thread has at
  most one active run at a time.
- **item** — one queued message, with a status drawn from
  `pendingInputStatusSchema`.
- **steer** — deliver an item into the run that is already going.
- **drain** — when a thread has no active run, start the next queued item as its
  own run.
- **head** — the oldest non-terminal item in a thread's queue (ordered by
  `createdAt`, ties broken by `id`); the only item a drain ever acts on.
- **hold** — a reason string parked on an item that stops it from steering or
  starting until a user resumes it.

## Why

- **One send action.** The person presses send once; the system decides whether
  the message joins the current turn or waits for the next. They never have to
  pick "insert" vs "queue" before sending.
- **A running tool is never interrupted.** A steered message is only ever
  delivered at the boundary between tool batches, before the next model request,
  so work in flight finishes first.
- **The queue lives on the server.** Closing the page does not stop it: when a
  run ends, the server starts the next queued item on its own.

## Design principles

Each design point maps to a named principle. The last column marks whether the
principle applies directly or by analogy. References are listed under
[References](#references).

| | Design point | Basis | Applies as |
|---|---|---|---|
| T1 | Insert only at the end of a tool batch, before the model request | Model API pairing constraint: a tool call must be immediately followed by its result, with no message in between | Direct — a hard constraint |
| T2 | Never interrupt a running tool | GC points (Agesen 1998): a collector interrupts a thread only at designated points, never at an arbitrary instruction | Analogy — carried from runtime systems to the agent loop |
| T3 | One send action; the system decides the destination | Mode errors (Norman 1981): the same action meaning different things in different modes invites mistakes | Direct |
| T4 | The queued item states where it will go, and once delivered it is marked at the place it took effect | Common ground (Clark & Brennan 1991): an utterance is not complete until the sender has evidence it was received | Analogy — from people to an agent |
| T5 | Steering applies only to the sender's own run, re-checked on the server every time | Least privilege and complete mediation (Saltzer & Schroeder 1975) | Direct |
| T6 | Take an item with the run ID as a precondition; on mismatch, change nothing | Optimistic concurrency control (Kung & Robinson 1981): check for a conflict at the validation stage, roll back on failure | Direct |
| T7 | At-least-once delivery with a fixed message ID, so a redelivery produces no second message | Idempotent receiver (Hohpe & Woolf 2003; Helland 2012) | Direct |
| T8 | "Delivered" is counted from the model call returning, not from the write to the queue | End-to-end argument (Saltzer, Reed & Clark 1984) | Direct |
| T9 | Bridge the gap between a run ending and the next turn starting through stored state, and start runs under a fixed idempotency key | Transactional outbox (Richardson 2018) | Direct |
| T10 | After a failed run, pause the queue and wait for the user to decide | Circuit breaker (Nygard 2007) | Analogy — the original targets remote calls |

Three decisions rest on engineering judgement rather than any theory, and are
called out as such:

- **Whether the model acts on a steered message** has no citable result; it is
  settled by behavioural evaluation, not argument.
- **Putting the new message at the end of the conversation** (rather than editing
  the system prompt) is a cost decision: it preserves the prompt-cache prefix.
- **The per-person per-thread queue cap of 10** is a placeholder with no basis.

## Item lifecycle

An item moves through five statuses (`pendingInputStatusSchema`): `pending`,
`starting`, `started`, `steered`, and `cancelled`. `applyPendingInputEvent`
applies one event to an item and either returns the next state or rejects the
event as an `illegal_transition`; it never throws.

```mermaid
stateDiagram-v2
    [*] --> pending: enqueue
    pending --> steered: steer
    pending --> starting: claim_start
    pending --> cancelled: withdraw
    pending --> pending: hold / resume
    steered --> pending: release (while unconfirmed)
    steered --> [*]: confirm (delivery recorded)
    starting --> started: start_succeeded
    starting --> pending: start_conflict / start_rejected
    started --> [*]
    cancelled --> [*]
```

The full transition table — every event the package accepts, with the guard that
must hold and the effect it has. Any event not listed for a status is an
`illegal_transition`.

| Event | From | Guard | To | Effect |
|---|---|---|---|---|
| `steer` | `pending` | no hold code | `steered` | records the steered run ID |
| `confirm` | `steered` | not yet confirmed | `steered` (now terminal) | records the delivery time |
| `release` | `steered` | not yet confirmed | `pending` | clears the steered run ID; may park a hold code |
| `claim_start` | `pending` | no hold code | `starting` | — |
| `claim_start` | `starting` | — | `starting` | idempotent re-claim |
| `start_succeeded` | `starting` | — | `started` | records the started run ID |
| `start_conflict` | `starting` | — | `pending` | no hold code — another run won |
| `start_rejected` | `starting` | — | `pending` | parks a hold code |
| `hold` | `pending` | — | `pending` | parks a hold code |
| `resume` | `pending` | — | `pending` | clears the hold code |
| `withdraw` | `pending` | — | `cancelled` | the author cancels |

`steered` is terminal only once it has been confirmed: an unconfirmed `steered`
item can still be released back to `pending` (see [Failure
handling](#failure-handling)). `isTerminalPendingInput` reports `true` for
`started`, `cancelled`, and confirmed `steered`.

Three hold codes are exported as constants: `previous_run_failed` (the queue is
paused after a failed run), `start_failed` (the author's run could not be
started), and `steer_content_failed` (the steered content could not be
delivered). A hold code is otherwise an opaque string, so the backend may park an
item with a code of its own.

The invariants, enforced jointly by the pure functions and database constraints:

- **I1** — every item ends in exactly one of confirmed `steered`, `started`, or
  `cancelled`.
- **I2** — an item is never both steered into a run and started as its own run.
  The one exception is a crash (see [Failure handling](#failure-handling)), where
  duplication is preferred over loss.
- **I3** — an item is only ever steered into a run started by its own author.
- **I4** — items that start their own run do so in queue (creation) order within
  a thread.
- **I5** — when a thread is idle, its last run is not parked waiting for the user,
  and the head carries no hold code, no `pending` item is left waiting. While a
  run is parked waiting for the user, items may wait; the list endpoint then
  reports the reason and offers a "continue" action.

## Joining the current run

`decideSteer(item, run)` returns either `{ kind: "steer" }` or
`{ kind: "next_turn", reason }`, where `reason` is one of
`pendingInputNextTurnReasonSchema`. The content of a message is identical across
all delivery paths; turn-level *settings* cannot change mid-run, so a message
carrying different settings runs as its own turn where those settings take
effect.

All of the following must hold to steer. The checks run in this order, and the
first that fails yields its reason:

1. An active run exists — otherwise `no_active_run`.
2. The item carries no hold code — otherwise `held`.
3. The author is the run's owner — otherwise `not_run_owner`.
4. The run's status is `running` (not waiting for approval, not cancel-requested)
   — otherwise `run_not_running`.
5. The run is a user-initiated chat run — not a scheduled, workspace-assistant, or
   other unattended run — otherwise `run_not_user_chat`.
6. The message uses no slash command or skill call (both replace the prompt or
   fix the tools, which is turn-level) — otherwise `uses_command_or_skill`.
7. The turn-level settings match and no mentioned source falls outside the run's
   source scope — otherwise `settings_differ`.
8. The message fits the run's remaining input budget — otherwise `too_large`.
   This is checked only when both the message's estimated tokens and the run's
   usable input tokens are known; if either is unknown, the size check is
   skipped.

A run started to continue after an approval or a question is itself a
user-initiated run, so it accepts steering on the same terms.

`turnSettingsKey(request)` builds the comparison key for check 7 from nine fields:
`llm`, `image`, `vision`, `imageProfileAlias`, `visionProfileAlias`, `tools`,
`sourceIds`, `mcpInstallIds`, and `localCaller`. All other fields — message
content, screen context, timezone, and so on — are ignored. The key is
insensitive to object key order, and `sourceIds` and `mcpInstallIds` are compared
as sorted sets, so reordering those lists does not change the key.

## Draining the queue

Draining is the idempotent action of starting the head item as a run when a
thread has no active run and the head carries no hold code.
`decideDrain(trigger, state)` returns one action:

- `{ type: "start_head", itemId }` — claim and start the head.
- `{ type: "hold_head", itemId, holdCode: "previous_run_failed" }` — park the
  head because the previous run failed.
- `{ type: "none", reason }` — do nothing, where `reason` is one of `active_run`,
  `empty`, `starting_in_progress`, `head_held`, or `parked_on_user`.

Triggers fall into two classes. An **automatic** trigger (`run_ended`,
`head_withdrawn`, `recovery`) must also find that the thread is not parked waiting
for the user, and will pause rather than start the head after a failed run. A
**user-action** trigger (`enqueue`, a user pressing "continue" → `resume`, a user
ending a parked question → `questions_ended`) means the user has chosen to move
forward, so it ignores the park and the failed-run pause and starts the head.

| Trigger | Class | Notes |
|---|---|---|
| Run reaches a terminal state (finished, cancelled) | automatic | Does not drain when the run itself ended by parking on a question or an approval |
| The head is withdrawn | automatic | |
| A message is enqueued | user action | As today: a message sent while the thread has no active run starts a run |
| The user presses "continue" | user action | |
| The user ends a parked question | user action | The turn only truly ends here, so this path is wired separately |
| An approval reply marks the run finished | not a trigger | The page then sends a resume request; the queue drains when *that* run ends |

**"Parked waiting for the user"** (`isParkedOnUser`) means the most recently
created run is `completed`, its finish reason is `user_question_requested` or
`tool_confirmation_requested`, and the user did not end it. The run status alone
is not enough: a parked run reads as `completed`.

How a run ended decides whether the queue proceeds:

| The run ended by | The queue |
|---|---|
| finishing normally | continues — the head drains |
| the user stopping it | continues |
| failing | pauses; the head is parked with `previous_run_failed` until the user continues or withdraws it |
| parking on a question or an approval | automatic triggers do nothing; it moves again when the user ends the question, continues, or sends a new message |

Claiming the head moves it `pending` → `starting` under a row lock, so two
processes draining at once cannot both claim it. If the process then crashes, an
item left in `starting` for longer than `PENDING_INPUT_STARTING_STALE_MS` (60
seconds — a placeholder with no basis) is treated as abandoned and may be
re-claimed; because the run is started under a fixed idempotency key, a
re-claim that races the original returns the run the first claim already
started rather than a second run.

## Failure handling

The take-into-a-run step (which changes an item's status) and the run writing its
checkpoint are not one transaction, so a crash can land between them. A run is
attempted once and is not resumed from a checkpoint, so only one case needs
handling: a run that ends by **failing or being cancelled**. Any item that was
taken into that run but whose delivery was never confirmed is released back to
`pending` and re-queued.

Redelivery is harmless because the message ID is fixed to the item's ID: delivering
the same message again replaces it in place rather than adding a second copy. If a
checkpoint had in fact been written before the crash, the message may appear once
in that history and once again in the next turn. The design prefers this
duplication over silently losing the message (T7).

## Boundaries

`src/ports.ts` defines the two ports the backend implements:

- **`RunStarter`** — given an item (`itemId`, `authorUserId`, `runKey`,
  `request`), starts a run under the author's identity through the existing run
  service, subject to the usual admission, stop, and quota checks. It returns
  `{ kind: "started", runId }`, `{ kind: "conflict" }` (another run started
  first), or `{ kind: "rejected", code }` (for example, out of quota or the
  account suspended).
- **`PendingInputNotifier`** — a fire-and-forget callback, given
  `{ workspaceId, threadId }`, invoked when a thread's pending inputs change so
  that open pages can refresh.

Storage is deliberately not a port in this package yet: persistence belongs to the
backend adapter, and a later task adds the storage port alongside the repository.

What this package — and this feature — does not do:

| Does not | Why |
|---|---|
| Skip or kill a running tool when steering | T1, T2; one tool runner tried skipping and reverted to waiting for the whole batch |
| Steer into a sub-agent | the main agent handles the message after the `task` tool returns; recorded as a known limitation |
| Let another member steer into my run | T5; billing is per member |
| Make the user choose "insert" vs "queue" before sending | T3 |
| Offer a one-tap "interrupt and send now" | pressing stop lets the queue continue on its own; revisit if asked |
| In-place edit or drag-reorder of queued items | withdraw-to-edit is enough |
| Add environment variables or feature flags | by project policy |

## Alternatives considered

**How to insert a message:**

| Approach | Verdict |
|---|---|
| A — Take items from the server table before the model call and append them as a state update | **Adopted** |
| B — Interrupt the current run and start a new one from the latest checkpoint | Not used: the running tools' output is lost, the UI becomes two assistant messages, and the billing unit changes |
| C — Give the model a "check for new messages" tool | Not used: relies on the model remembering to check |
| D — Rewrite only the request sent to the model, without changing conversation state | Not used: the message never enters the checkpoint, so the next turn's history omits it |
| E — Insert it as a mid-conversation system message | Not used: OpenAI-compatible chat APIs have no such message type, and this is the user's own wording, which should appear as the user's message |

**How to display a steered message:**

| Approach | Verdict |
|---|---|
| a — A real user-message row, with a block in the assistant timeline pointing to it | **Adopted**: same persistence and rendering as a normal send; still one assistant message per turn, so snapshots and reconnects need no structural change. The cost is that every place reading the conversation in order must use the fold function |
| b — A render block inside the assistant message carrying only text | The first version's approach, dropped: it cannot carry images or web content, and is a second code path separate from normal messages |
| c — A new user-message row, splitting the assistant message in two at the insertion point | Not used: a turn has a single assistant message ID that billing, thinking, snapshots, and reconnect all hang on; the runner would need large changes |
| d — A new user-message row, neither folded nor split | Not used: the user message would sit after a still-growing assistant message, out of line with where it takes effect |

**Where the queue lives:**

| Approach | Verdict |
|---|---|
| 1 — A server table; the server starts the next run when a run ends | **Adopted** |
| 2 — A server table, but an open page still starts the next run | Not used: closing the page stops the queue |
| 3 — Pre-create a run row in a `queued` state for each queued message | Not viable: the one-active-run unique index counts a `queued` run as active |
| 4 — Keep a client queue, persisted only to browser local storage | Not used: once steering exists the server must know all pending messages, so a second client queue is redundant |

## Prior art

How a few other agent tools handle a message sent during a run. Each row cites a
public source, and every cell reflects only what that cited page states.

| Tool | Send during a run | When it is inserted | Where the queue lives | Editing a queued item |
|---|---|---|---|---|
| [Claude Code](https://code.claude.com/docs/en/interactive-mode.md) | press `Enter` while Claude works; it queues the message rather than interrupting the turn | while a tool runs, delivered within the same turn once the tool calls finish; otherwise held until the turn ends | not specified (Claude Code holds and lists the queued messages until they are sent) | press `Up` to take it back into the input and edit it |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) | input sent while a turn is active steers that turn (the `turn/start` request) | into the active, in-flight turn; the server marks the item `isSteer: true` | the steered input reaches the active turn via the app server; where any other queued input is held is not specified | not specified |
| [pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/usage.md) | `Enter` sends, `Alt+Enter` queues a follow-up | an `Enter` message waits until the current response and its tool calls finish, then guides the next response; an `Alt+Enter` follow-up waits until the current task finishes | not specified; aborting returns queued messages to the editor | take it back into the editor (`Alt+Up`) |
| [LangGraph Platform](https://docs.langchain.com/langsmith/double-texting) | enqueue, interrupt, and rollback each start a new run; reject refuses the new input | no in-run injection | server (a LangSmith Agent Server feature) | not specified |

What this informed: neither Claude Code nor pi interrupts a running tool, and
both deliver the message at the same point — once the current tool calls finish,
before the next model request. Codex, per its app-server protocol, applies a
delivered prompt to the active, in-flight turn.

## References

- Agesen, O. (1998). *GC Points in a Threaded Environment.* Sun Microsystems Laboratories, TR-98-70.
- Clark, H. H. & Brennan, S. E. (1991). Grounding in communication. In *Perspectives on Socially Shared Cognition* (pp. 127–149). American Psychological Association.
- Helland, P. (2012). Idempotence Is Not a Medical Condition. *ACM Queue*, 10(4).
- Hohpe, G. & Woolf, B. (2003). *Enterprise Integration Patterns* (Idempotent Receiver). Addison-Wesley.
- Kung, H. T. & Robinson, J. T. (1981). On Optimistic Methods for Concurrency Control. *ACM Transactions on Database Systems*, 6(2), 213–226.
- Norman, D. A. (1981). Categorization of action slips. *Psychological Review*, 88(1), 1–15.
- Nygard, M. T. (2007). *Release It!* (Circuit Breaker). Pragmatic Bookshelf.
- Richardson, C. (2018). *Microservices Patterns* (Transactional outbox). Manning.
- Saltzer, J. H. & Schroeder, M. D. (1975). The Protection of Information in Computer Systems. *Proceedings of the IEEE*, 63(9), 1278–1308.
- Saltzer, J. H., Reed, D. P. & Clark, D. D. (1984). End-to-End Arguments in System Design. *ACM Transactions on Computer Systems*, 2(4), 277–288.

## Development

```sh
pnpm --filter @sourceweft/pending-input test
pnpm --filter @sourceweft/pending-input check-types
```

The tests run on Node's built-in test runner through `tsx` and cover the
transitions, the eligibility and drain decisions, and a randomized sweep that
checks invariants I1–I5 over many event sequences. The package is pure, so none
of this needs a database, a queue, or network access.
