# Dependency patches

## OpenAI-compatible local services

`openai@7.55.0` adds two default-off options, covering source, ESM, CommonJS and
their declarations:

- `allowUnauthenticated` permits construction and requests without authentication
  headers. SourceWeft derives it only for a GLOBAL System `openai-compatible`
  Provider without a declared or actual global credential. The adapter supplies
  `apiKey: null`, `adminAPIKey: null`, `organization: null` and `project: null`
  to prevent both LangChain and the SDK from using ambient credentials. It does
  not activate a Provider and is never inherited by BYOK.
- `ignoreEnvironmentHeaders` prevents implicit `OPENAI_CUSTOM_HEADERS` merging.
  The OpenAI SDK adapters set it for authenticated requests too: otherwise an
  ambient Authorization header could override the BYOK user's key. Explicit
  Provider headers retain their existing behavior. No-auth also suppresses
  ambient headers independently.

Every OpenAI SDK adapter, authenticated or not, also passes
`adminAPIKey: null`, `organization: null` and `project: null`, so the ambient
`OPENAI_ADMIN_KEY`, `OPENAI_ORGANIZATION`, `OPENAI_ORG_ID` and
`OPENAI_PROJECT_ID` never reach a Provider. That part needs no patch.

LangChain drops null header values, so constructor-only support plus null auth
headers is insufficient. The explicit SDK flag controls header validation too.
Default SDK credential checks remain unchanged. The patch does not replace
transport, model conversion, retries or streaming, or create a dummy API key.

The root override pins the version (`@langchain/openai` 1.8.4 requires SDK 7),
and pnpm applies this patch to its peer variants. Review the patch before
upgrading OpenAI: SDK 7 added a `credential` option beside the patched
`OPENAI_CUSTOM_HEADERS` line, so that hunk does not apply to SDK 6. Use:

```sh
pnpm patch openai@7.55.0 --edit-dir /tmp/openai-sdk-edit
pnpm patch-commit /tmp/openai-sdk-edit --patches-dir patches
pnpm install --frozen-lockfile
```

Run the full model-gateway tests, including `openai-sdk-options.test.ts` for ESM
and CommonJS, `unauthenticated-system.test.ts` for actual adapters, and backend
`local-llm-no-auth.database.test.ts` for config sync, real HTTP, database credentials and
GLOBAL/BYOK isolation. Check Docker prune includes the patch and frozen lockfile.

## BullMQ on cron-parser 5

`bullmq@5.81.3` pins `cron-parser` 4.9.0, and no 4.x release fixes the
advisory about unbounded cron ranges. The root override moves it to
`cron-parser` 5, which renamed `parseExpression` to
`CronExpressionParser.parse`. The patch changes that call in the job scheduler
and the repeat strategy (ESM and CommonJS) and the option type in the
declarations, the same way BullMQ 6 does. SourceWeft schedules nothing through
BullMQ patterns today; without the patch, using one would throw, and a bundler
could not link the ESM build.

`cron-parser` 5 has no `utc` or `nthDayOfWeek` option: use `tz: "UTC"`.
`node scripts/ci/verify-security-patches.mjs` checks both builds. Drop the patch
and the override together when moving to BullMQ 6, which also removes
`queue.client` and stores paused jobs differently.

## Gemini transport

These two patches restore native Gemini chat and embeddings through the host's
controlled fetch. They keep the existing Gemini protocol and LangChain response
conversion. They do not install a global fetch override or switch protocols.

- `@google/generative-ai@0.24.1`: expose fetch in model RequestOptions, retain
  wrapped error causes, propagate already-aborted signals, and prevent the
  unused aggregate streaming promise from causing an unhandled rejection.
  The returned aggregate promise and the primary stream still reject on error.
- `@langchain/google-genai@2.3.6`: pass fetch to chat and embedding requests,
  retain it when using cached content, pass cancellation signals, and throw a
  failed embedding batch instead of substituting empty vectors.

ESM, CommonJS, and their declarations are patched. Both versions are pinned;
these patches must be reviewed before either dependency changes. The SDK's
separate file/cache management `@google/generative-ai/server` entry is outside
this integration and is not patched.

Use the standard pnpm workflow to edit a patch:

```sh
pnpm patch @google/generative-ai@0.24.1 --edit-dir /tmp/gemini-sdk-edit
pnpm patch-commit /tmp/gemini-sdk-edit --patches-dir patches
pnpm install --no-frozen-lockfile --ignore-scripts
pnpm install --frozen-lockfile --ignore-scripts
```

Use the equivalent command for `@langchain/google-genai@2.3.6`. `pnpm patch`
applies the existing patch to a clean package; do not modify the installed
`node_modules` directly. After changes, run the model-gateway tests and backend
`src/shared/model-gateway/gemini-network.test.ts` against a local HTTP server.
The tests include native chat, streaming, tools/history, schema, embeddings,
credential isolation, policy refusal, ordinary retry behavior, and cancellation.

## Streamdown streaming state

`streamdown@2.5.0` replaces the parsed-block `useEffect`/`setState` mirror with
`useDeferredValue`, retaining synchronous blocks for static and animated output.
This prevents React's nested-update cascade during long streaming replies.
The ESM chunk is the published runtime for both Web and UI consumers; pnpm's
patch hash in the lockfile ensures CI installs the same implementation.

The implementation follows [upstream PR #530](https://github.com/vercel/streamdown/pull/530)
at `3be0f504afae7e2f77bd6b6da84519618bcd2b91`, which was still open on 2026-09-08.
Review/remove this patch when adopting an upstream release containing the fix.
`long-reply-rendering.test.tsx` exercises the real renderer and scheduler with
long growing Markdown in both streaming modes; it reproduces the cascade on
the unpatched package. Do not wrap its frame loop in `act()`, which drains
each update and hides this scheduling failure. Also verify a live long chat
through publication, final reply, reload, and artifact download.

## Deep Agents: child approval middleware and Windows drive paths

`deepagents@1.16.5` reuses an explicitly supplied
`HumanInTheLoopMiddleware` when constructing custom and implicit general-purpose
children, instead of appending a second middleware with the same name. Root
agent construction already supports replacing this named native middleware;
child construction must honor the same composition when the host preserves
the original approval map while guarding checkpoint-only preparation steps.

The ESM and CommonJS runtime chunks are patched. A child with no supplied
approval middleware still receives the original native middleware and original
`interruptOn` map. This hunk does not disable approvals, accept an undocumented
disable sentinel, or alter subagent tools. Review/remove it when adopting an
upstream version with equivalent child middleware composition.

The second change is in filesystem permissions. `validatePath` requires a path
to start with `/`, and a conversation bound to a Windows PC works in a drive
path (`C:/Users/me/...`): building the agent failed with `path must be
absolute`, so no such conversation ever ran. One added line turns a
forward-slash drive path into `/C:/Users/me/...` (drive letter upper-cased)
before the existing checks. The rest of the layer is unchanged and keeps
working on that form: rules, the closing `/**` deny, `..` and `~` refusal,
listing filters. It accepts nothing that was refused for another reason:
backslashes, `C:foo`, UNC paths and relative paths are still rejected.

SourceWeft owns the other half in
`apps/backend/src/modules/threads/agent/permission-paths.ts`: rules are
written in the leading-slash form, and `DrivePathCompositeBackend` turns a
checked path back into the drive path before any backend is asked, so routes,
the PC and the model only ever see `C:/...`. Denial messages are the one place
the leading-slash form shows. `local-device-paths.test.ts` runs the installed
SDK against a Windows working directory (every file tool, paths outside it,
listing filters, a read-only sub-agent) and fails at agent construction if the
line is lost in an upgrade. Remove the line when upstream accepts drive paths.

Use the standard `pnpm patch deepagents@1.16.5` workflow followed by explicit
non-frozen and frozen installs with `--ignore-scripts`. Verify the installed
SDK's actual general-purpose child approval fixture in
`step-budget-full-stack.test.ts`, including the last normal preparation step,
real approval/resume and closing. Keep the complete root/child budget, saved-AI
replay, read-only scope and native approval tests; do not validate only the
root agent or replace approval with an unconditional allow.

These are the only two changes the `deepagents` patch carries. Two earlier
hunks are gone because upstream now does the same: `read_file` failures are
marked `status: error` since 1.15.0, `write_file` and `edit_file` since 1.16.2.
The separate `langchain` patch (the model node pushed the same middleware
`Command` twice) was dropped with `langchain` 1.6, which de-duplicates it.

## macOS sandbox proxy endpoint

`@anthropic-ai__sandbox-runtime@0.0.83.patch` applies to the existing pinned
SourceWeft runtime tarball. For the owned, authenticated macOS HTTP/SOCKS mux
only, generated proxy endpoints use `127.0.0.1`, matching the IPv4 listener,
instead of relying on `localhost` address-family resolution inside Seatbelt.
Ports, proxy credentials, `NO_PROXY`, target-address policy and sandbox rules
are unchanged. External proxy settings, SOCKS-only configuration, Linux and
Windows keep their original behavior.

Run `apps/desktop/sandbox-sidecar/tests/proxy-endpoint.test.ts` against the
installed package and retain the original real macOS sandbox CI assertions.
Local passes do not substitute for that CI verification. Refs #427.
