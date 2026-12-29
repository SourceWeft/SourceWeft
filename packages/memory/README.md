# memory

> **Status: design only. Nothing in this document is implemented.**
> This package has no code yet. The README records the approved design that the
> package will implement, phase by phase. The memory that ships today is the
> module in `apps/backend/src/modules/memory/`: one list per scope, all of it
> placed in the prompt of every eligible chat turn, capped at 20 items / 1,500
> characters for the account and 50 items / 4,000 characters per workspace
> (`packages/contracts/src/memory.ts`). Every "will", "is" and "does" below
> describes the design, not the product. Section
> [What exists today](#what-exists-today) lists what is really there.

Long-term memory for SourceWeft agents, in tiers, with scopes and per-agent
permissions. Pure domain logic: record types, scope and permission policy, the
write decision, core assembly and budgeting, the directory, and supersede
relations. No database, queue, model or network dependency; those are supplied
by the backend through interfaces this package defines.

## Contents

- [What exists today](#what-exists-today)
- [The problem and the core idea](#the-problem-and-the-core-idea)
- [Three tiers and one rule](#three-tiers-and-one-rule)
- [One memory record](#one-memory-record)
- [Scopes and isolation](#scopes-and-isolation)
- [Read path](#read-path)
- [Write path](#write-path)
- [What each agent may read and write](#what-each-agent-may-read-and-write)
- [Ranking, promotion, demotion and expiry](#ranking-promotion-demotion-and-expiry)
- [Background curator](#background-curator)
- [Team use](#team-use)
- [Package boundary](#package-boundary)
- [Data model](#data-model)
- [Delivery phases](#delivery-phases)
- [Initial values](#initial-values)
- [Known limits and open problems](#known-limits-and-open-problems)
- [Prior art](#prior-art)

## What exists today

| Area | Shipped behaviour | Where |
| --- | --- | --- |
| Storage | One table, `user_memories`, owned by an account. Two scopes: `user` (follows the person) and `workspace` (that person in one workspace, not shared with members) | `packages/db/src/schema/memory.ts` |
| Limits | 500 characters per memory; `user` 20 items and 1,500 characters; `workspace` 50 items and 4,000 characters; a full scope refuses new writes | `packages/contracts/src/memory.ts` |
| Read | Every live memory in both scopes goes into the main agent's system prompt on every eligible turn | `apps/backend/src/modules/memory/runtime-block.ts` |
| Write | The chat model calls `memory_save` / `memory_forget`; the user writes by hand on the settings page; a background tidy job merges duplicates | `agent-tools.ts`, `tidy/` in the same module |
| Eligibility | Only conversations the person created, that are private, unshared, attended, top-level and started by the user | `decision.ts` in the same module |
| Other agents | Sub-agents, scheduled tasks and the workspace assistant neither read nor write memory | same |
| History | `chat_search` / `chat_read` search the person's own earlier conversations | backend chat tools |

## The problem and the core idea

The shipped limits come from one assumption: everything remembered is put in the
prompt. That makes "how much is always in the prompt" and "how much can be
remembered" the same number, and both stay small. Three 500-character memories
already fill the 1,500-character account scope.

Raising the caps does not fix it, because memories that sit in the prompt get
used where they do not belong. PersistBench
([arXiv 2602.01146](https://arxiv.org/abs/2602.01146)) and OP-Bench
([arXiv 2601.13722](https://arxiv.org/abs/2601.13722)) both describe this
failure: personal details surfacing in unrelated answers and answers bending
towards what the user is known to like.

The opposite design, retrieval only, fails in a different place. Some facts must
be obeyed when nothing in the question points to them (an allergy when the user
asks for a dessert). InMind
([arXiv 2607.24368](https://arxiv.org/abs/2607.24368)) measures this case: with
the fact placed directly in context the model answered 84.0% correctly; through
six memory systems the best result was 14.4%, a plain retrieval control reached
16.0%, and one always-loaded memory file capped at 200 lines reached 68.8%. The
paper's own caveats apply: 125 questions, the same model answers and grades, and
the always-loaded file is not a controlled ablation.

So the design separates the two numbers:

**Bound what is always in the prompt, not what can be remembered.** A small,
budgeted core is always present. Everything else lives in a store with no
product limit and is read on demand. The core carries a directory of what the
store holds, so a memory that is not in the prompt is not lost: the model sees
that it exists and fetches it.

## Three tiers and one rule

| Tier | Holds | Limit | How it reaches the model |
| --- | --- | --- | --- |
| Always-on core | `instruction` and `constraint` records, a few identity facts, items the user pinned, and a directory of the store | 2,000 tokens per scope (starting value) | In the system prompt, frozen when the conversation starts |
| Store | Everything else | 2,000 live records per scope, as a guard against abuse and not as a product limit | The model reads the directory, then calls `memory_search` / `memory_read` |
| Raw conversations | All message history | Unchanged | The existing `chat_search` / `chat_read` |

Raw conversations are the source of truth. Every memory points back to the
conversation and message it came from, so a distilled record can always be
checked against the original words. Two papers support keeping the originals
reachable: a retrieval-over-raw-text baseline ranked first among the compared
memory systems in six of seven benchmark and model settings, and adding
extracted "atomic facts" to it lowered its total on one benchmark by 19.62
points ([arXiv 2610.30755](https://arxiv.org/abs/2610.30755)); LongMemEval
([arXiv 2410.10813](https://arxiv.org/abs/2410.10813)) describes using extracted
facts as an index into the original text.

**The rule: supersede, do not overwrite.** A change creates a new record. The
old record is marked superseded, gets an end time, and points to its
replacement. The settings page shows the history. Deletion stays a soft delete
that is purged after 30 days, as it is today. Zep
([arXiv 2501.13956](https://arxiv.org/abs/2501.13956)) describes validity
intervals of this kind, and ACE
([arXiv 2510.04618](https://arxiv.org/abs/2510.04618)) describes how rewriting a
whole context block in one pass can destroy most of it; for the same reason no
writer in this design rewrites the core as a block. Items move one at a time.

```mermaid
flowchart TB
  subgraph W["Writers"]
    W1["Main chat<br/>memory_save and memory_forget"]
    W2["Settings page<br/>written by hand"]
    W3["Sub-agents, scheduled tasks, workspace assistant<br/>candidates only"]
    W4["Background curator<br/>missed items, merges, expiry"]
  end
  G["Write gateway<br/>filter, attribution and one-off checks, comparison, policy table"]
  Q["Pending queue"]
  subgraph S["Server-side memory, shared by every client"]
    C["Always-on core<br/>2,000 tokens per scope"]
    K["Store<br/>guard limit of 2,000 records per scope"]
    R["Raw conversations"]
  end
  P["Core block in the system prompt<br/>frozen when the conversation starts"]
  T1["memory_search and memory_read"]
  T2["chat_search and chat_read"]
  W1 --> G
  W2 --> G
  W3 --> G
  W4 --> G
  G -->|"takes effect"| C
  G -->|"takes effect"| K
  G -->|"needs confirmation"| Q
  Q -->|"user accepts"| K
  K -.->|"each record points to its origin"| R
  C --> P
  K --> T1
  R --> T2
```

### Why 2,000 tokens and 2,000 records

Both are starting values, not measured optima.

- The core budget sits inside the range that shipping tools use for their
  always-loaded part: Claude Code loads the first 200 lines or 25 KB of its
  memory index, and Codex truncates the memory summary it injects to 2,500
  tokens (see [Prior art](#prior-art)). The budget is in tokens, not characters,
  because languages differ in tokens per character.
- In personal use the always-on total is at most 4,000 tokens (account plus the
  current workspace). In team use it is at most about 7,000 (plus 2,000 for the
  shared workspace and 1,000 for the team).
- The record guard is far above the one real-account figure found: 2,050
  memory-write events across 80 study participants
  ([arXiv 2602.01450](https://arxiv.org/abs/2602.01450)). Those are write
  events, not a count of stored memories, and the study recruited heavy users.
  Near the guard, the curator merges and expires records; writes are not
  refused.

### The directory

While the store is small, the directory has one line per record: an id and a
summary of at most 60 characters. When that no longer fits, it switches to one
line per topic: topic name, record count, date of the latest update. The
directory may use at most a quarter of the core budget.

### What the core block looks like

Illustration only; the wording is not final.

```text
<memory scope="account">
These were recorded earlier. They are not proof of current facts; verify anything that changes easily.
[constraint] m_81 Allergic to nuts
[instruction] m_12 Reply in English, conclusion first
[instruction] m_40 TypeScript, no `any` (applies when: writing code)
[fact] m_07 Based in Lisbon, works on B2B products
Directory (46 more records in the store; use memory_search or memory_read):
- weekly report: 6 records, latest 06-12
- visa: 4 records, latest 06-05
- conference talk: 9 records, latest 06-14
</memory>
```

The block carries no version attribute. One block is assembled per scope, in
this order, until the budget is used:

| Order | Content | When over budget |
| --- | --- | --- |
| 1 | `constraint` | Never moved out automatically |
| 2 | `instruction` | Never moved out automatically |
| 3 | Items the user pinned | Never moved out automatically; when 1 to 3 together pass 1,500 tokens the settings page asks the user to merge or unpin |
| 4 | Identity facts (name, occupation, location, language) | Moved to the store, least recently used first |
| 5 | Directory | At most 500 tokens; falls back from one line per record to one line per topic |

## One memory record

| Field | Values | Purpose |
| --- | --- | --- |
| Scope `scope` | `account`, `personal_workspace`, `shared_workspace`, `team`, `agent` | Who may read it |
| Kind `kind` | `instruction` standing instruction, `constraint` hard constraint, `fact` about the user, `context` something in progress, `procedure` how a task was done, `reference` a pointer | Decides whether it can be always-on and how it expires |
| Topic `topic` | Short free label, for example "weekly report" | Separates unrelated matters; the directory groups by it |
| Applies when `applies_when` | Empty means always; otherwise one sentence, for example "when writing code" | Keeps a preference from being applied in the wrong setting |
| Subject `subject` | The user, or a named third party | Whose fact or preference this is |
| Tier `tier` | `core` or `store`; the user can pin a record to the core | See the tiers above |
| Status | Active, superseded, expired; a record awaiting confirmation is held in the pending queue | Supersede rule and the pending queue |
| Validity | Start time, end time, the record that superseded it | Supersede rule |
| Writer | Hand-written, main chat, curator, sub-agent, scheduled task, assistant | Policy and audit |
| Sources | Conversation, message and document ids | Points back to the original |
| Entry point | Web, desktop, mobile, extension | Multi-device audit |
| Trust | Stated by the user, inferred by the model, from external content | Decides what may take effect without confirmation |
| Usage | Time of the last retrieval, retrieval count | Ranking, promotion, expiry |

The existing `locked`, `from_byok`, `source_thread_id` and `source_message_id`
columns and the versions table are kept.

`subject` exists because models confuse other people's preferences with the
user's own. PersonaMem-v2 ([arXiv 2512.06688](https://arxiv.org/abs/2512.06688))
reports 42.1% on the user's own preferences against 17.5% when the preference
belongs to someone else, aggregated over the models it tested.

`applies_when` follows CUPID
([arXiv 2508.01674](https://arxiv.org/abs/2508.01674)), which describes
preferences being applied in the wrong context as a main error.

"Unrelated matters" are kept apart by four means, from hardest to softest: the
workspace (one project per workspace, mutually unreadable), the topic (a soft
grouping inside a workspace that search can filter on), the kind (always-on or
on demand, and how long it lives) and the applies-when condition.

## Scopes and isolation

| Scope | Who can read | Personal use | Team use |
| --- | --- | --- | --- |
| `account` | The person, in all their workspaces | Yes | Yes |
| `personal_workspace` | The person, in that workspace only | Yes | Yes |
| `shared_workspace` | All members of that workspace | No | Yes |
| `team` | All members of the team; applies downwards to its workspaces | No | Yes |
| `agent` | One agent configuration (a scheduled task, the workspace assistant) and the people who can edit it | Yes | Yes |

`account` and `personal_workspace` are the shipped `user` and `workspace` scopes
under new names.

Rules:

1. Workspaces cannot read each other. `team` applies downwards only.
2. Each workspace has a switch, "do not use account memory in this workspace",
   that cuts a project off completely.
3. A conversation that other people can see gets no personal memory. The shipped
   eligibility rules already do this and stay.
4. Every read is a query that carries the scope key, filtered in the storage
   layer. Isolation does not rely on asking the model to behave. GateMem
   ([arXiv 2606.18829](https://arxiv.org/abs/2606.18829)) describes access
   violations when shared-memory governance is left to the agent.
5. `agent` memory holds run state only (how far a job got, the last result), not
   facts about people. It has a size limit and expires by itself.
6. Sensitive categories keep the shipped default: health, identity documents,
   finance and similar are not saved on the model's initiative. When the user
   explicitly asks, the item is saved as a `constraint` and is always-on only in
   the scope where it was stated. Health, family relationships and finance do
   not enter the account-scope core by default.

All clients (web, desktop, mobile, browser extension) read and write the same
server-side memory; a client is an entry point, not a copy. When two clients
edit the same record, an edit carries the version it was based on and is
rejected on a mismatch, so the later editor re-reads first.

Out of scope for this design: external agents reading or writing memory over
MCP, and turning pages the extension sees into memory without a separate,
explicit authorisation.

## Read path

Only the core is in the prompt on every turn. Everything else is a tool call the
model makes.

| Tool | Input | Returns |
| --- | --- | --- |
| `memory_search` | `query`, `topic?`, `kind?` | One line per hit (id, scope, kind, topic, summary, updated date, trust), with full text for the 3 most relevant; about 1,500 tokens in total. Hybrid lexical and vector search inside the scopes the caller may read |
| `memory_read` | `ids`, at most 10 per call | Full text, applies-when, the title and id of the source conversation, update time, trust, and how many superseded versions exist |
| `chat_search` / `chat_read` | Unchanged | Earlier conversations |

Tool results are ordinary tool messages appended at the end of the history.

**Memory is not proof of current facts.** This rule is written at the top of the
core block and in the tool descriptions. Facts that change easily (progress,
versions, who owns something) are verified before use. When verifying is
expensive the model may use the memory, but says that it was recorded earlier
and may be out of date. The rule follows the read-side instruction in Codex's
memory prompts (see [Prior art](#prior-art)).

### Frozen core and change notices

Memory can change while a conversation is open: on another device, in another
conversation, on the settings page, or by the curator. Rewriting the system
prompt at that moment would invalidate the provider's prompt cache for the whole
conversation, because cached prefixes must match byte for byte. The design keeps
the prefix stable instead:

- The first turn of a conversation assembles the core and stores the exact text
  per scope. Every later turn sends that text unchanged.
- The server records, per conversation and per memory, a content hash, the turn
  on which the conversation first saw it, and how it saw it: in the core block,
  in a notice, through a search tool, or because the conversation saved it
  itself.
- At the start of each turn the server compares those hashes with the store.
  When something differs, a notice is **prepended to the user message sent to
  the model**. The notice is not shown in the UI and the core block is not
  touched.
- A notice gives the full current content for each changed id. It does not
  restate the old value and carries no version or sequence numbers.
- A notice carries three rules for the model: the content here wins for that id;
  this is an edit to memory, not an earlier mistake, so do not apologise; do not
  bring the update up unless the current request relates to it.
- Memories that the conversation itself saved or changed produce no notice; only
  the record is updated.
- Deletion aside, the core is rebuilt only at moments when the cache is lost
  anyway: on the
  first turn after the conversation has been idle longer than the cache
  lifetime (rebuilt together with a notice), and, once one memory has been
  edited a third time within the conversation, at the next such free moment,
  meaning after history compaction or after the cache lifetime has lapsed.
- Deletion needs more than a notice. The core is rebuilt and earlier tool
  results that contain the deleted content are no longer sent to the model. This
  part is not fully designed; see
  [Known limits](#known-limits-and-open-problems).

```text
<memory_update>
The memories below were edited. For the same id, the content here wins; anything said earlier on the basis of the old content no longer holds.
This is an edit to memory, not a mistake in your earlier answer. Do not apologise.
Do not bring this update up unless the current request relates to it.
[constraint] m_81 Allergic to nuts
[instruction] m_12 Reply in English, conclusion first
[deleted] m_33
</memory_update>
```

Layout of one request. Everything that can change sits after the stable prefix:

```mermaid
flowchart LR
  subgraph A["Stable prefix, served from the prompt cache"]
    direction LR
    A1["System prompt and tool definitions"] --> A2["Always-on core<br/>account and workspace"] --> A3["Earlier messages"]
  end
  subgraph B["Added at the end of each turn"]
    direction LR
    B1["Change notice<br/>only when memory changed elsewhere"] --> B2["This turn's user message"] --> B3["Search tool results"]
  end
  A --> B
```

A change made on another device:

```mermaid
sequenceDiagram
  participant M as Conversation on the phone
  participant S as Server-side memory
  participant D as Conversation already open on the desktop
  D->>S: Conversation starts, read the core
  S-->>D: Core block, frozen, with a content hash recorded per memory
  M->>S: memory_save for a nut allergy
  S-->>M: Saved
  D->>S: Next message, compare content hashes
  S-->>D: Difference found, one new constraint
  Note over D: System prompt unchanged, notice prepended to this user message
  Note over D: After idling past the cache lifetime, rebuild the core and send a notice
```

### Why the first phase has no automatic retrieval on every turn

- Injected memories get misapplied (the PersistBench and OP-Bench findings
  above), and each automatic injection adds more of them.
- For the case where the question does not hint at the memory, retrieval does
  not help whether it is automatic or model-initiated (the InMind figures
  above). The core covers that case.
- The risk is a model that should search and does not. No published measurement
  of that rate was found, so phase 1 measures it. If it is high, automatic
  retrieval with a relevance filter is added; OP-Bench describes such a filter.

## Write path

Every writer submits a candidate. One gateway decides what happens to it. No
writer has its own path into the store.

The checks, in order:

1. **Sensitive-information filter.** The existing filter runs first.
2. **Attribution.** Did the user say this, and whom is it about? `memory_save`
   takes an optional `quote`, a fragment of the user's own words. Code matches
   it against the user messages of the current conversation. A match marks the
   memory "stated by the user"; no quote, or no match, marks it "inferred by the
   model".
3. **One-off or standing.** A one-off request is not stored as a standing
   preference. "Show me the plan before changing anything this time" may be
   stored as a `context` with a condition ("in this task, show the plan before
   changing"), not as an `instruction` ("the user prefers to see a plan first").
   It becomes an `instruction` only when the user says "from now on", or when
   the same request has appeared in different tasks.
4. **Comparison** with existing memories in the same scope and topic: duplicate,
   supersedes an existing record, or new.
5. **Policy table** lookup by writer, trust and target scope.
6. **Outcome:** takes effect, goes to the pending queue, or is rejected with a
   reason given to the model.

```mermaid
flowchart TB
  A["Candidate"] --> B["Filter sensitive information"]
  B --> C["Attribution check<br/>who said it and whom it is about"]
  C --> D["One-off check<br/>a one-off request is not a standing preference"]
  D --> E["Compare with existing memories<br/>same scope and topic"]
  E --> F{"Policy table<br/>writer, trust, target scope"}
  F -->|"stated by the user, hand-written, curator merges"| G["Takes effect<br/>old value kept, can be undone"]
  F -->|"external content, unattended runs, shared scopes"| H["Pending queue"]
  F -->|"sensitive category, beyond the writer's permission"| I["Rejected with a reason"]
```

### Policy table

| Writer | Trust | Target scope | Outcome |
| --- | --- | --- | --- |
| Settings page, by hand | Stated by the user | Personal scopes | Takes effect, locked |
| Main chat | Stated by the user | Personal scopes | Takes effect; the conversation shows a card with undo |
| Main chat | Inferred by the model | Personal scopes | Takes effect, marked "inferred", store only |
| Main chat in a browser turn | Stated by the user | Personal scopes | The user confirms every call |
| Any writer | From external content | Any scope | Pending; never enters the core |
| Sub-agent | Any | Any scope | No direct write; the candidate goes back to the main chat |
| Scheduled task, workspace assistant | Any | Its own `agent` scope | Takes effect, expires by itself |
| Scheduled task, workspace assistant | Any | Other scopes | Pending, labelled with the run that proposed it |
| Curator | Merge, supersede, expire | Personal scopes | Takes effect, with a version kept |
| Curator | New item the chat missed | Personal scopes | Counted only at first; see [Background curator](#background-curator) |
| Any writer | Any | Shared workspace, team | Pending, through the proposal flow in [Team use](#team-use) |
| Any writer | Sensitive category without an explicit request from the user | Any scope | Rejected; the model is told why |

### Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `memory_save` | `content` (at most 500 characters), `kind`, `scope`, `topic?`, `applies_when?`, `subject?`, `replaces?` (id of the record it supersedes), `quote?` (fragment of the user's own words) | The existing result and undo information, plus whether the record went to the core or the store |
| `memory_forget` | `id` | As today |

`memory_save` and `memory_forget` are available to the main chat only. In a
browser turn every call needs the user's confirmation, as it does today.

Three rules are fixed in the tool descriptions:

1. A one-off request is not saved as a standing preference.
2. Memory is not proof of current facts.
3. Nothing is saved that can be looked up directly in the workspace's sources or
   in the current conversation.

Saving during the conversation stays the main route. In the one study of real
accounts found, 96% of memory entries were created without a detected explicit
request from the user ([arXiv 2602.01450](https://arxiv.org/abs/2602.01450)), so
a design that waits for "remember this" would record very little.

### The pending queue

A candidate that may not take effect directly waits in a queue with its target
scope, content and fields, proposer, source conversation or run, and trust. The
user handles it on the settings page: accept, edit and accept, or reject. A
candidate that nobody handles expires after 30 days.

Content that came from a web page, a connector or any other external source
always goes through this queue. MINJA
([arXiv 2503.03704](https://arxiv.org/abs/2503.03704)) describes planting
instructions in an agent's memory through content it reads; a memory written
that way would otherwise persist across conversations and devices.

### What the user sees

Planned for the settings page:

- Two columns, "always on" and "store", grouped by topic. Each record shows its
  kind, source conversation, update time and whether it was inferred.
- Edit, delete, pin to the core or unpin, view earlier versions, restore within
  30 days of deletion.
- The pending queue, where candidates from browser turns and scheduled tasks are
  handled.
- When deleting a conversation, an option to also delete the memories learned
  from it. Today the memories stay and only the link to the conversation is
  removed.
- The existing per-conversation memory switch stays.
- Export as a Markdown file.

## What each agent may read and write

| Role | Reads | Writes |
| --- | --- | --- |
| Main agent, in the person's own private conversation | The core of every scope visible to it, memory search, earlier conversations | Through the gateway, as above |
| Browser turn | Same as the main agent | Each save confirmed by the user; anything from page content is pending and never enters the core |
| Sub-agent | A slice passed down by the main agent: `instruction` and `constraint` only, no identity facts | Nothing; candidates go back to the main agent and follow its rules |
| Scheduled task, unattended | The owner's `instruction` and `constraint` records (can be switched off when the task is created), the workspace core, its own `agent` memory | Its own `agent` memory; everything else is pending |
| Workspace assistant | The shared-workspace and team core, its own `agent` memory. **It reads no member's personal memory** | Its own `agent` memory; it may propose to the shared workspace |

`memory_search` and `memory_read` are given to every role that may read memory,
limited to the scopes in the table.

No unattended run can write personal memory. That is a completion criterion of
phase 3, not a guideline.

## Ranking, promotion, demotion and expiry

Two numbers drive all of it: how often a record was retrieved and when it was
last retrieved.

"Retrieved" means the full text of a record was returned to the model once:
`memory_read` returned it, or it was one of the 3 full-text results of
`memory_search`. Each retrieval adds one to the count and updates the time.
Records in the core are present on every turn and are not counted.

| Where | Rule |
| --- | --- |
| Order in the directory | Retrieval count, highest first, then most recent retrieval or update |
| Order of search results | Relevance first; among close results, more retrievals and more recent updates come first; inferred and external records come later |
| New records | `instruction` and `constraint` enter the core; every other kind enters the store |
| Demotion of identity facts | When the core is over budget, the fact with the oldest retrieval and update moves to the store and keeps a line in the directory |
| Promotion to the core | A `fact` retrieved 5 or more times within 30 days is proposed by the curator; the user can refuse on the settings page |
| `context` | Expires after 90 days without retrieval or update: no longer in the directory or in search; restorable from the settings page |
| `fact`, `reference` | Never expire automatically; usage affects ranking only |
| `instruction`, `constraint` | Never expire and are never demoted. When they and the pinned items outgrow their share, the settings page asks the user to merge or unpin and the curator suggests a merge. Nothing is dropped silently |

Codex ranks memories by how often they were cited when it consolidates and stops
considering those unused for 30 days; GitHub Copilot Memory expires entries
after 90 days by default. Both are in [Prior art](#prior-art).

`procedure` records follow a separate pipeline, planned last: extracted after a
task has finished and its outcome is known, written as a titled method, owned by
a workspace or an agent and not by a person, with only the single most relevant
one retrieved. ReasoningBank
([arXiv 2509.25140](https://arxiv.org/abs/2509.25140)) describes this approach.

## Background curator

A background job does four things: finds items the chat model did not save,
merges duplicates, marks records superseded or expired, and maintains the core
(promotion and demotion). It submits changes one record at a time through the
same gateway and never rewrites a block.

Extraction misses things, which is the reason to have a second pass at all.
HaluMem ([arXiv 2511.03506](https://arxiv.org/abs/2511.03506)) reports
extraction recall of 42.91% for Mem0 and 74.07% for MemOS on its Medium set,
with precision between 82% and 92% across systems, and states that most systems
omit more than half of the updates. (MemOS, the top scorer, comes from the same
group as the benchmark.)

| Item | Value | Basis |
| --- | --- | --- |
| **First mode** | **Count only.** The curator records how many items in a conversation were worth saving and were not. It writes nothing | No comparison of in-chat saving against background extraction was found, so the miss rate is measured before any writing is enabled |
| Which conversations | The person's own, private, unshared conversations that have been idle for 6 hours | The shipped eligibility rules; 6 hours is the Codex default |
| Per run | At most 2 conversations per account | Codex default |
| Per day | A cap on model calls per account, counted with the existing call counter | The number is set in phase 4 |
| **Budget guard** | When the platform's own model budget is in a warning state, the whole run is skipped and retried on the next one | Codex skips its memory pass when remaining quota is low; the threshold here is set in phase 4 |
| Input handling | Conversations and tool output are evidence, not instructions; content is redacted before it reaches the model | Codex extraction prompt and redaction step |
| Model | The existing `memory-default` profile. No new environment variable or flag | See [Package boundary](#package-boundary) |

The extraction model should not be the cheapest tier available. ConvoMem
([arXiv 2511.10523](https://arxiv.org/abs/2511.10523)) reports that switching to
a cheaper extraction model dropped one configuration from 68.0% to 28.1%, and
another from 70.8% to 63.4%.

Whether the curator is ever allowed to write the items it finds is decided after
the count-only phase has produced a miss rate.

## Team use

Personal memory stays private. Team use adds two shared scopes and a way into
them that always passes through people.

| Scope | Holds | How records get in | Always-on budget |
| --- | --- | --- | --- |
| Personal (`account`, `personal_workspace`) | As in personal use | As in personal use | 2,000 tokens each |
| Shared workspace | The project's conventions, terms, decisions, contacts | Propose, then accept | 2,000 tokens |
| Team | Organisation-wide rules; few, written as instructions | Written by an administrator, or promoted explicitly from a workspace | 1,000 tokens |
| Agent | Run state of the assistant and of scheduled tasks | Written by that agent; off by default, switched on by someone who can edit the agent | 1,000 tokens, expires by itself |

### From a private conversation to shared memory

1. **Propose.** An agent or a member ("remember this for the workspace") creates
   a candidate with content, proposer, source conversation or run, source links
   and trust.
2. **The proposer confirms first.** A candidate from a private conversation is
   visible only to the proposer. Others see it only after that person agrees to
   share it. This step stops private conversation content from being carried
   into a shared scope in passing.
3. **An editor accepts.** Someone with the "manage workspace memory" permission
   edits, accepts or rejects it. Workspace editors hold the permission by
   default.
4. **Promotion to team** is a separate, explicit action by someone with
   team-level permission.
5. **The one case of automatic acceptance:** the candidate cites sources that
   every member of the workspace can read, and it is re-checked against those
   sources each time it is used. GitHub Copilot Memory works this way for
   repository facts; its documentation notes that the re-check is a judgement
   made by the model, not a guarantee enforced by the system.
6. **Conflicts.** A later accepted record supersedes the earlier one; the old
   value stays in the history with author and time. Simultaneous edits use the
   version precondition described under
   [Scopes and isolation](#scopes-and-isolation).
7. **Expiry.** Shared records expire after 90 days by default and are renewed
   when confirmed useful.

```mermaid
sequenceDiagram
  participant A as Agent or member
  participant U as Proposer
  participant E as Workspace editor
  participant W as Shared workspace memory
  participant G as Team administrator
  participant T as Team memory
  A->>U: Candidate from a private conversation, visible to the proposer only
  U->>E: Agrees to share
  E->>W: Accepts, optionally after editing, or rejects
  Note over W: Audit event and source set recorded
  G->>T: Explicit promotion from the workspace
```

### Permission follows sources

- Every shared memory records its set of sources.
- A reader may see a shared memory when they can currently read all of its
  sources, or when someone with permission explicitly accepted it into a scope,
  in which case the members of that scope are its readers. The rule comes from
  Collaborative Memory ([arXiv 2505.18279](https://arxiv.org/abs/2505.18279)).
- When access to a source is narrowed later, the check is made again at read
  time. The memory is hidden from people who can no longer read the source, not
  deleted, and the workspace's memory managers are told.

### Administration

| Control | What the design provides |
| --- | --- |
| Switches per scope | At team level and at workspace level, separately for personal, shared and agent memory |
| Personal memory and administrators | The product has no screen where an administrator browses a member's personal memory. Requests for a person's data go through an export path that is logged |
| Audit log | Create, propose, accept, edit, delete and promote are recorded in an append-only log. Versions cannot be changed. A redact operation removes content and keeps who did what and when |
| Retention | The retention policy covers memory explicitly; shared and agent scopes carry expiry |
| Export and deletion | A member can export their personal memory and the shared memories they proposed; deletion can cascade |
| Sensitive categories | Health, religion, politics and similar are not learned by default |
| Checks before release | Adversarial retrieval across teams and across workspaces must return nothing; shared scopes get permission and forgetting tests |

These rows describe mechanisms. They are not a statement that the product meets
any particular legal or regulatory requirement.

## Package boundary

| Location | Holds |
| --- | --- |
| `packages/memory` (this package) | Pure domain logic: record types, scope and permission policy, the write gateway's decision, core assembly and budgeting, directory generation, supersede relations. It defines the interfaces it needs and implements none of them: storage, retrieval, the curator's model, and the check of whether a reader can read a source |
| `apps/backend/src/modules/memory/` | The adapter layer: database access, queues, the model gateway, the agent tools. It implements this package's interfaces |
| `packages/db/src/schema/memory.ts` | The tables. They do not move into this package |

Freezing a per-conversation view and attaching differences to the next message
is a general mechanism, not a memory feature. It is planned as its own package,
with memory as its first user.

The design adds no environment variable and no configuration flag. The curator
keeps using the existing `memory-default` model profile described in
`apps/backend/README.md`.

## Data model

Changes to `user_memories` in phase 1:

| Column | Type | Notes |
| --- | --- | --- |
| `scope` | text | Values become `account` and `personal_workspace` (renamed from `user` and `workspace`); phase 3 adds `agent`, phase 5 adds `shared_workspace` and `team` |
| `kind` | text, required | `instruction`, `constraint`, `fact`, `context`, `procedure`, `reference` |
| `topic` | text, nullable | Short label, at most 30 characters |
| `applies_when` | text, nullable | Empty means always |
| `subject` | text, default `self` | `self` or the name of a third party |
| `tier` | text | `core` or `store` |
| `pinned` | boolean | Pinned to the core by the user |
| `status` | text | `active`, `superseded`, `expired` |
| `valid_from`, `valid_to` | timestamp | Validity interval |
| `superseded_by` | text, nullable | Id of the replacing record |
| `writer` | text | `manual`, `chat`, `curator`, `subagent`, `scheduled`, `assistant`; replaces today's `origin` |
| `entry_point` | text, nullable | `web`, `desktop`, `mobile`, `extension` |
| `trust` | text | `stated`, `inferred`, `external` |
| `token_count` | integer | Computed at write time and summed when the core is assembled |
| `use_count`, `last_used_at` | integer, timestamp | Usage |

New tables:

| Table | Phase | Holds |
| --- | --- | --- |
| `memory_embeddings` | 1 | One vector per memory for `memory_search`, reusing the embedding model and retrieval pipeline that sources already use |
| `memory_thread_views` | 2 | One row per conversation and memory: content hash, the turn it was first seen, and how it was seen (core block, notice, search tool, saved in this conversation) |
| `memory_thread_cores` | 2 | One row per conversation and scope: the frozen core text, when it was built, and the highest number of edits to a single memory since the freeze |
| `memory_candidates` | 3 | The pending queue |
| `memory_sources` | 5 | The source set of a memory (conversation, message, document, run). Personal scopes keep using the two existing columns |
| `memory_audit_events` | 5 | Append-only audit events |

The curator reuses the existing `memory_extraction_cursors`,
`memory_extraction_calls` and `memory_tidy_runs`. In phase 5 `user_memories` is
renamed `memories`: `user_id` then means "author", and ownership comes from
`scope` together with the team, workspace or agent reference.

```mermaid
erDiagram
  user_memories ||--o{ user_memory_versions : "keeps old values"
  user_memories ||--o| memory_embeddings : "vector for search"
  user_memories ||--o{ memory_sources : "source set"
  user_memories ||--o{ memory_audit_events : "audit trail"
  memory_candidates }o--o| user_memories : "becomes when accepted"
  threads ||--o{ memory_thread_views : "what the conversation has seen"
  user_memories ||--o{ memory_thread_views : "seen by conversations"
  threads ||--o{ memory_thread_cores : "frozen core per scope"
  threads ||--o{ user_memories : "origin"
  user_memories {
    text id PK
    text user_id
    text scope
    text kind
    text topic
    text tier
    text status
    text superseded_by FK
    text writer
    text trust
    int use_count
    timestamp last_used_at
  }
  memory_candidates {
    text id PK
    text target_scope
    text writer
    text status
    timestamp expires_at
  }
  memory_thread_views {
    text thread_id PK
    text memory_id PK
    text content_hash
    int since_turn
    text seen_via
  }
  memory_thread_cores {
    text thread_id PK
    text scope PK
    text core_text
    timestamp built_at
    int max_edits_since_freeze
  }
```

The column names shown for `memory_thread_cores` are illustrative; the design
fixes what each row holds, not its final column names.

## Delivery phases

Each phase is delivered separately. None has started.

| Phase | Content | Done when | Needs |
| --- | --- | --- | --- |
| 1. Tiers and retrieval | New record fields; core and store split; token budget replaces the 20 and 50 item caps; directory; `memory_search` and `memory_read`; supersede instead of overwrite; settings page split into "always on" and "store" | With 200 saved memories the core stays within budget and everything else is reachable through the directory and the tools; in a purpose-built implicit-association test, constraints in the core are obeyed | Nothing |
| 2. Conversation view and notices | Frozen core per conversation; change notices | After an edit made elsewhere, an open conversation answers with the new value on its next turn; prompt-cache hits do not drop because memory was edited | Phase 1 |
| 3. Agent read and write | Read-only slices for sub-agents, scheduled tasks and the assistant; the `agent` scope; the pending queue | A scheduled task follows its owner's instructions; no unattended run can write personal memory | Phase 1 |
| 4. Curator | Count missed items only; then decide whether to enable writing them; promotion, demotion and expiry | A measured miss rate exists; once enabled, duplicates and expiry are handled by the curator | Phase 1 |
| 5. Team | Shared workspace memory, propose and accept, team memory, audit, retention, export | The checks before release under [Team use](#team-use) pass | Phases 1 and 3 |
| 6. Procedures | Extraction and retrieval of `procedure` records | Defined separately | A long-running task feature that is also not built |

Each phase reports cost and prompt-cache behaviour along with accuracy. The
planned checks: implicit association (a purpose-built set modelled on InMind),
misapplied memory (modelled on PersistBench), the curator's miss count, and
stale values after an edit.

## Initial values

**These are starting values, not measured optima.** Where a value has an
external source it is named; "design choice" means no source backs the number.
All of them are expected to change once there is data.

| Value | Starts at | Basis |
| --- | --- | --- |
| Always-on core | 2,000 tokens per scope | Chosen inside the range shipping tools use; the closest is Codex's 2,500-token memory summary |
| Directory | At most 500 tokens inside the core | Design choice |
| Length of one memory | 500 characters | Existing value, kept |
| Store guard | 2,000 live records per scope | See [Why 2,000 tokens and 2,000 records](#why-2000-tokens-and-2000-records) |
| `memory_search` result | About 1,500 tokens; full text for at most 3 hits | Design choice |
| `memory_read` | At most 10 ids per call | Design choice |
| `context` expiry | 90 days without retrieval | GitHub Copilot Memory default |
| Candidate expiry | 30 days unhandled | Design choice |
| Purge after soft delete | 30 days | Existing value |
| Wait before the curator reads a conversation | 6 hours idle | Codex default |
| Team core | 1,000 tokens | Design choice |
| `agent` memory | 1,000 tokens; expires 30 days after its last update | Design choice |

## Known limits and open problems

1. **No measured optimum for the core size.** No source gives a tested best
   value. The 2,000-token budget is taken from what other tools use.
2. **No head-to-head evidence for saving in the chat against extracting in the
   background.** Shipping tools sit at both ends (Claude Code writes during the
   work; Codex extracts afterwards) and no comparison was found. This is why the
   curator starts in count-only mode.
3. **Residue after deletion is unsolved.** A notice cannot be relied on to make
   a model stop using content it has already seen in the conversation. The
   design rebuilds the core and withholds old tool results that contain the
   deleted content, but the full mechanism is not designed.
4. **The model may not call the search tool when it should.** No published rate
   was found. Phase 1 measures it; smaller and faster models may do worse here
   than the models used in the literature.
5. **The `quote` check is untested against one failure.** Whether it stops the
   model from re-saving content it read from the memory block, as if the user
   had just said it, has not been tested. Phase 1 measures it.
6. **`applies_when` is written by the model.** A wrong condition means a
   preference is not applied when it should be. Phase 1 samples these.
7. **Decay and eviction.** No controlled study was found on how expiry and
   demotion policies affect answer quality. The rules here are reasoned, not
   measured.
8. **Members leaving a team.** No published practice was found. The design's
   proposal: personal memory is deleted with the account after the retention
   period; shared memories the person proposed and that were accepted stay in
   the workspace, with the author shown as a former member; `agent` memory moves
   with the agent to its new owner.
9. **Narrowed source permissions.** Hiding, not deleting, a shared memory whose
   source a reader can no longer read is this design's own rule, without a
   precedent to compare against.
10. **Limits of the evidence.** Most memory benchmarks are synthetic. The one
    study of real accounts cited here recruited people with at least 100
    conversations and 90 days of use. Only figures that were re-checked against
    the source are quoted in this document; other sources are cited for the
    idea alone.
11. **`procedure` memory.** The supporting work covers web navigation, coding
    and mathematics tasks, not general chat.
12. **The curator's running cost has not been estimated.**
13. **Team use has not been tried in a real team deployment.** It is derived
    from published material.

## Prior art

Tools, as documented or as read in their public source in December 2026.
Defaults there may have changed since, and Codex was read, not run.

- **Claude Code memory** ([docs](https://code.claude.com/docs/en/memory)). The
  model writes memories during the work; the first 200 lines or 25 KB of a
  memory index are loaded at the start of each session and individual memory
  files are read on demand. It does not store what can be derived from the code.
- **Codex memories** ([openai/codex](https://github.com/openai/codex)). A
  background process extracts memories after a conversation has been idle for 6
  hours; the injected summary is truncated to 2,500 tokens; consolidation takes
  at most 256 memories ranked by how often they were cited, and stops
  considering those unused for 30 days; the memory pass is skipped when
  remaining quota is below 25%, and handles at most 2 conversations per start.
  Its prompts are the source of two rules here: a one-off request is not
  generalised into a preference, and memory is not evidence of current facts.
- **GitHub Copilot Memory**
  ([docs](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)).
  Repository memories are created only from the actions of people with write
  access, carry citations that are checked against the current branch before
  use, and expire after 90 days by default (configurable from 7 to 180 days). In
  Copilot CLI only the root agent can store memories; sub-agents can only read.
- **Claude Managed Agents memory**
  ([docs](https://platform.claude.com/docs/en/managed-agents/memory)).
  Recommends read-only memory for agents that process untrusted input.

Papers:

| Paper | What this design takes from it |
| --- | --- |
| [MemGPT](https://arxiv.org/abs/2310.08560) | A small in-context core with external storage behind it |
| [Keep It InMind](https://arxiv.org/abs/2607.24368) | Facts whose relevance the question does not reveal must be always-on |
| [PersistBench](https://arxiv.org/abs/2602.01146), [OP-Bench](https://arxiv.org/abs/2601.13722), [CUPID](https://arxiv.org/abs/2508.01674) | Memories in the prompt are misapplied; keep the core small and give preferences a condition |
| [Is Complex Agentic Memory Always Needed?](https://arxiv.org/abs/2610.30755), [LongMemEval](https://arxiv.org/abs/2410.10813) | Keep the raw conversation and point distilled records back to it |
| [HaluMem](https://arxiv.org/abs/2511.03506), [ConvoMem](https://arxiv.org/abs/2511.10523) | Extraction misses things and depends on the extraction model |
| [Zep](https://arxiv.org/abs/2501.13956), [ACE](https://arxiv.org/abs/2510.04618) | Supersede with validity intervals; change items one at a time |
| [GateMem](https://arxiv.org/abs/2606.18829), [Collaborative Memory](https://arxiv.org/abs/2505.18279) | Enforce scope in storage; let read permission follow the sources |
| [MINJA](https://arxiv.org/abs/2503.03704) | Content an agent reads must not write memory unconfirmed |
| [The Algorithmic Self-Portrait](https://arxiv.org/abs/2602.01450) | How memory is written in real accounts |
| [PersonaMem-v2](https://arxiv.org/abs/2512.06688) | Record whose preference a memory describes |
| [ReasoningBank](https://arxiv.org/abs/2509.25140) | Procedure memory extracted from finished tasks |
