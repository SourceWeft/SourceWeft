# Backend

This directory contains the backend runtime for SourceWeft.

The default development and Docker runtime is Node **22.23.2**; Node **24** is
also supported. Root/backend engines accept `^22.13.0 || ^24.0.0`, and CI tests
22.23.2 and 24.18.0. See [Node runtime policy](docs/node-runtime.md).

The backend is one codebase with three runtime entry points (API, worker, and
scheduler). Its main directories are:

- `src/api`: HTTP API process
- `src/worker`: async job consumer process
- `src/scheduler`: timed job dispatcher process
- `src/modules`: business modules
- `src/shared`: shared backend utilities

Use `pnpm run dev` in this directory to start all three processes.

BullMQ + Redis power background jobs on three queues. The primary queue runs
jobs including source parsing, connector sync, model pricing sync, and durable
chat runs. Durable chat runs manage queueing, heartbeats, cancellation, approval
pauses, and buffered events that clients can re-attach to over SSE. See the
[threads module](src/modules/threads/README.md) for the run lifecycle and the
distinction between durable and direct streaming. Deliverable pipelines run on
their own queue through the worker's deliverable host (see the
[worker guide](src/worker/README.md)), and skill registry imports run on the
third.

Commercial billing is optional and disabled by default
(`SOURCEWEFT_COMMERCIAL_ENABLED=false`); without it, credits and pages are
neither metered nor enforced. Payment checkout additionally needs
`SOURCEWEFT_SAAS_ENABLED=true` and a payment provider. The
[billing module guide](../../enterprise/billing/README.md) covers what core
retains without the module, activation, usage accounting, checkout, and
subscription configuration.

Ops alerts from the scheduler, billing, and provider cost reconciliation are
recorded in `ops_alerts` and logged by the [ops module](src/modules/ops/README.md).
They are on by default; email goes out only when `OPS_ALERT_EMAILS` is set, and
`BACKEND_ALERTS_ENABLED=false` turns alerts off.

Auth and workspace MVP notes:

- Better Auth is mounted at `/api/auth/*`.
- Google sign-in mirrors GitHub's Better Auth callback pattern. Configure
  `AUTH_GOOGLE_SIGNIN_WEB_CLIENT_ID` and
  `AUTH_GOOGLE_SIGNIN_WEB_CLIENT_SECRET`; the Google Cloud OAuth client must
  allow `<NEXT_PUBLIC_API_BASE_URL>/api/auth/callback/google`.
- Google One Tap and native mobile sign-in use ID tokens. Configure
  `AUTH_GOOGLE_ONE_TAP_CLIENT_ID` and `AUTH_GOOGLE_MOBILE_CLIENT_ID` for those
  audiences; they do not choose the browser OAuth redirect client.
- The iOS app signs in with its own Google OAuth client and with Sign in with
  Apple. `AUTH_GOOGLE_IOS_CLIENT_ID` adds the iOS client as an accepted
  ID-token audience (only while the Google web client is configured), and
  `AUTH_APPLE_APP_BUNDLE_ID` names the app whose Apple identity tokens are
  accepted. Neither is a secret. `/v1/auth/config` reports both to the app as
  `nativeSignIn`.
- Sign in with Apple on the web sign-in page (and so in the desktop app, which
  signs in through it) is turned on by `AUTH_APPLE_SERVICES_ID`, the Apple
  Services ID the browser redirect flow runs as. Its return URL is
  `<NEXT_PUBLIC_API_BASE_URL>/api/auth/callback/apple`, and its primary App ID
  should be the iOS app so both reach the same account. The same Better Auth
  Apple provider still accepts the iOS app's identity tokens. `/v1/auth/config`
  reports it to the page as `webSignIn.apple`.
- Sign in with Apple also needs the Sign in with Apple key
  (`AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_PRIVATE_KEY`); a bundle
  id or Services ID without it, or the key without either, fails configuration
  loading.
  After each Apple sign-in the app posts its one-time authorization code to
  `POST /v1/auth/apple/authorization-code`; the backend exchanges it for a
  refresh token, kept encrypted on the user's `apple` row in `account`; a web
  sign-in's refresh token is encrypted there on the way in. Each is stored with
  the Apple client it was issued to, because Apple revokes a token only as that
  client. Deleting the account revokes it at Apple first (App Store guideline 5.1.1(v)),
  and any failure aborts the deletion with a retryable error.
- Workspace APIs are exposed at `/v1/teams/:teamId/workspaces` and `/v1/context/*`.
- Run `pnpm migrate` to apply Better Auth migrations followed by Drizzle business migrations.
- Run `pnpm db:generate` after schema changes to generate new Drizzle migration files.

Environment template: `apps/backend/.env.example`.

For production/test access to internal MCP/OAuth services, configure
`MCP_ALLOWED_INTERNAL_ORIGINS`. See [MCP network and authentication setup](docs/mcp-network.md).
Backend dev commands use `NODE_ENV=development` and skip endpoint address
restrictions, including proxy fake-IP checks. TLS and credential protections remain active.

Under strict address policy, System Provider endpoint declarations
grant network permission; extra BYOK origins use `LLM_ALLOWED_INTERNAL_ORIGINS`.
See [LLM network setup and adapter limits](docs/llm-network.md), including the
native Gemini patches and unauthenticated local System OpenAI-compatible models.
Embedding configuration changes follow [index identity protection](docs/embedding-index-safety.md).
Embedding usage observation retains known batch usage without changing billing.
Artifact reuse, conflicts and object cleanup follow
[publication safety](docs/artifact-write-safety.md).
Catalog refresh, retrieval failures and model request limits follow
[failure and request-option semantics](docs/model-failure-semantics.md).

The Agent runtime lives in [src/modules/threads/agent/](src/modules/threads/agent/).
Sandbox orchestration is implemented in
[sandbox-service/service.ts](src/modules/threads/agent/sandbox-service/service.ts),
with capability-contributed providers discovered by the
[provider registry](src/modules/threads/agent/sandbox-service/provider-registry.ts).
See [Sandbox Execution (Alpha)](../../docker/sandbox-execution.md) for deployment
requirements, command approval, and the boundary between temporary sandbox files
and durable working files.

Model gateway catalog sync:

- Global provider keys remain optional environment variables.
- Global Provider activation is separate from credentials. Each gateway declares
  `activation.env` plus a boolean default; the named `*_ENABLED` variable controls
  deployment intent while `apiKeyEnv` supplies only credentials. A gateway is
  globally ready only when it is enabled and its declared credential is present.
- The shipped config references `OPENROUTER_ENABLED` (default `true`) and
  `ORCAROUTER_ENABLED` (default `false`). Setting either API key never changes the
  corresponding activation state.
- DeepInfra, DeepSeek, SiliconFlow, and other custom Providers require a custom
  gateway entry. Their environment variables have no effect until that entry
  references them. Example:

  ```json
  {
    "slug": "deepinfra-default",
    "providerName": "deepinfra",
    "providerKind": "deepinfra",
    "baseUrl": "https://api.deepinfra.com/v1",
    "baseUrlEnv": "DEEPINFRA_API_BASE",
    "apiKeyEnv": "DEEPINFRA_API_KEY",
    "activation": {
      "env": "DEEPINFRA_ENABLED",
      "default": false
    }
  }
  ```

- A gateway's `supports` lists what its Provider serves. The accepted values
  are `chat`, `tool_calling`, `json_schema`, `json_schema_strict`,
  `embeddings`, `rerank`, `asr`, `tts`, `image` and `video`. Any other value
  has no effect and is logged as a warning when the configuration loads (it
  is not refused, so existing configs keep starting). Chat and vision catalog
  discovery need `chat`
  and `tool_calling`, and the system model needs `chat` and `json_schema`.
- Declare `json_schema_strict` only for a Provider that enforces a strict
  `response_format: { type: "json_schema", json_schema: { strict: true } }`.
  Structured calls that pin no method then send a strict JSON schema whenever
  the schema allows it: every object closed with `additionalProperties: false`
  and every property listed in `required`, with no `oneOf`, `allOf`, `not`,
  conditionals, pattern-keyed properties or `$ref`/`$defs`. On OpenRouter such
  a request also sends `provider.require_parameters: true`, merged with the
  route's `only`/`sort`, so only endpoints that honour the schema serve it; a
  non-strict `json_schema` request keeps OpenRouter's normal routing.
  Per-model exceptions are handled automatically: when the Provider refuses
  the request (OpenRouter's 404 "No endpoints found that can handle the
  requested parameters", a 400 saying the response format is unavailable or
  not supported, or a 400 "Invalid schema for response_format"), the call is
  retried once the way it would run without the flag (for DeepSeek, the schema
  as an available tool), the warning `model-gateway.structured-output-fallback`
  records the reason, and that Provider and model skip strict output for an
  hour in that process. Other errors are not retried. The shipped OpenRouter
  gateway declares it; OrcaRouter does not until it is verified. BYOK requests
  that reuse a Provider definition inherit it with the rest of `supports`.
- For Docker, bind-mount the complete custom JSON into the container and set
  `MODEL_GATEWAY_GLOBAL_CONFIG_PATH` to that container path. Changing the path
  variable alone does not mount a host file.
- Dynamic provider model discovery is configured per gateway in
  `apps/backend/config/model-gateway.global.json` with
  `modelCatalog.enabled`; the removed `MODEL_GATEWAY_SYNC_OPENROUTER_CATALOG`
  environment variable is no longer used.
- A gateway's optional `displayName` sets its catalog label without changing
  `providerName`. Set `modelCatalog.displayNameOverrides` to map exact
  provider model IDs to catalog labels, for example
  `{"openai/gpt-6-luna":"GPT 6 Luna"}`. Unlisted models retain their
  discovered names. Hand-written chat, image, and vision profiles may also
  declare `displayName`; removing a configured name restores the catalog or
  alias fallback on the next sync.
- If `modelCatalog.kinds` is omitted, the scheduler imports every model kind
  that the catalog adapter can classify and the gateway transport supports.
- A profile may list several `targets` instead of one inline target; the
  gateway tries them in `priority` order and moves to the next one when a
  Provider fails in a way another Provider could serve (timeout, 429, 5xx,
  an unfunded account, a rejected key), never for a malformed request. A
  multi-target profile must state its `pricing` (a block or `litellmKey`),
  because each target may bill differently. Embedding profiles have one more
  rule: every target must serve the **same model**, compared by the last `/`
  segment of `targetModel` ignoring case, so `BAAI/bge-m3` on one Provider
  and `Pro/BAAI/bge-m3` on another are one model and one vector space, while
  two different embedding models behind one alias are refused at load. The
  embedding index identity is the profile, that canonical model and the
  requested dimensions; which Provider produced a vector is not part of it,
  so adding, removing or reordering same-model targets, or moving a Provider
  to another endpoint, neither changes the identity nor asks for a rebuild.
  Example:

  ```json
  {
    "profileId": "global:embedding:bge-m3-1024",
    "profileAlias": "embed-default",
    "modelAlias": "embed-default",
    "routingStrategy": "priority",
    "requestedDimensions": 1024,
    "pricing": { "inputCostPerToken": 0.00000001 },
    "targets": [
      {
        "gatewaySlug": "deepinfra-default",
        "providerName": "deepinfra",
        "targetModel": "BAAI/bge-m3",
        "priority": 1
      },
      {
        "gatewaySlug": "siliconflow-cn-default",
        "providerName": "siliconflow-cn",
        "targetModel": "Pro/BAAI/bge-m3",
        "priority": 2
      }
    ],
    "isDefault": true,
    "isActive": true
  }
  ```

- An `asr` profile whose `profileAlias` is `asr-dictation` turns on composer
  voice dictation. Dictation is routed only through this profile, never the
  default `asr` profile, so the feature stays off until the profile is added.
  The shipped config declares none. Price it by audio duration with
  `inputCostPerSecond`, since segments are charged by the seconds they
  transcribe. Example:

  ```json
  {
    "profileId": "global:asr:dictation",
    "profileAlias": "asr-dictation",
    "modelAlias": "asr-dictation",
    "kind": "asr",
    "gatewaySlug": "deepinfra-default",
    "providerName": "deepinfra",
    "targetModel": "Qwen/Qwen3-ASR-0.6B",
    "pricing": { "inputCostPerSecond": 0.00000333 },
    "isActive": true
  }
  ```

- `memory-default` is a reserved profile alias. Memories are saved only during a
  chat by the model you are chatting with (its `memory_save` tool); nothing reads
  chat messages after the fact. The `memory-default` profile powers one thing
  only: the background **memory tidy** job, which merges duplicate and superseded
  saved memories (it never adds anything and never sees any chat). The profile is
  internal and platform-paid (`platform_paid_memory`): it is never listed in a
  model selector, never selectable as a thread, persona or scheduled-task model,
  and a GLOBAL user turn or deliverable job may never run on it. The tidy is
  routed only through this profile, never the default `chat` profile, so it stays
  off until the profile is added — there is no environment variable and no
  fallback. The shipped config declares none. When declared, `modelAlias` must
  equal `memory-default`, it must not be the default chat profile, and it must not
  route to a BYOK gateway (a BYOK gateway records $0 for a call the platform
  pays); any other shape fails config loading. Route it to a cheap model with
  structured-output support — a DeepSeek Flash style model through the same
  provider as `chat-default` is the suggested choice:

  ```json
  {
    "profileId": "global:chat:memory-default",
    "profileAlias": "memory-default",
    "modelAlias": "memory-default",
    "kind": "chat",
    "gatewaySlug": "<your-chat-gateway>",
    "providerName": "<your-provider>",
    "targetModel": "deepseek/deepseek-chat",
    "pricing": { "litellmKey": "deepseek/deepseek-chat" },
    "isActive": true
  }
  ```

  BYOK-derived (`from_byok`) and locked memories are never sent to this model or
  modified by the tidy. See `modules/memory/tidy/` and the scheduler README.

- Hand-written profiles in the JSON remain available when catalog sync is
  disabled. Global dynamic catalog import skips models that cannot be matched
  to LiteLLM pricing/capabilities; BYOK still allows manual unknown models.
- An image profile's `imageGeneration` block declares two things. `controls`
  (`aspectRatio`, `quality`, `style`, each with `values`) is the single source
  of truth for what the picker offers. `request` declares how the gateway talks
  to the Provider for that profile, so a model whose OpenAI-compatible endpoint
  ignores `size` can be routed to the Provider's native endpoint without any
  model name in code:

  ```json
  {
    "imageGeneration": {
      "request": { "endpoint": "native", "sizing": "aspect_ratio" },
      "controls": {
        "aspectRatio": {
          "values": ["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]
        }
      }
    }
  }
  ```

  `endpoint` is `openai` (`POST {baseUrl}/images/generations`, with
  `/openai` inserted for DeepInfra gateways) or `native`
  (`POST {baseUrl}/inference/{targetModel}` with `prompt` plus the sizing
  fields; `n`, `response_format` and `quality` are not sent). `sizing` is
  `size` (`"1344x768"`), `dimensions` (`width`/`height`) or `aspect_ratio`
  (`aspect_ratio: "16:9"`; ratios outside the native enum `1:1, 16:9, 9:16,
4:3, 3:4, 3:2, 2:3` are sent as `custom` with `width`/`height`). Pixel
  values for `dimensions` and `custom` are scaled into 256–1440 in multiples
  of 16. `auto` sends no sizing field on the `dimensions` and `aspect_ratio`
  conventions. Omitting `request` means `{ "endpoint": "openai", "sizing":
"size" }`, today's wire format; any other value fails configuration loading.
  A native reply's `images[]` data URLs are decoded like OpenAI `b64_json`
  (MIME type and pixel size recorded on the artifact), and a reported
  `inference_status.cost` becomes the actual Provider cost, as OpenRouter's
  `usage.cost` does. `openai-compatible` and `deepinfra` gateways honour the
  block; OpenRouter and SiliconFlow transports have their own request shapes
  and ignore it.

System model:

The platform makes some model calls on its own behalf, for no team: the AI
overviews of public market entries (skills and MCP servers), with the
categories that come with them. These go through the system model (`withSystemModel` in
`src/shared/model-gateway/system-client.ts`), never through a tenant's billing.
Model calls a user triggers (titles, ingestion, retrieval) stay billed to that
user's team.

| Variable                     | Meaning                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYSTEM_MODEL_ENABLED`       | Strict boolean, default `false`. Only `true`, `false`, `1` or `0` (any case, surrounding whitespace ignored); any other value fails configuration loading.                            |
| `SYSTEM_MODEL_PROVIDER`      | The `providerName` of a gateway in the global gateway config whose definition is borrowed, e.g. `openrouter`.                                                                         |
| `SYSTEM_MODEL_API_KEY`       | The dedicated key for these calls.                                                                                                                                                    |
| `SYSTEM_MODEL_NAME`          | The model id at that Provider, e.g. `deepseek/deepseek-v4.1-flash`.                                                                                                                   |
| `SYSTEM_MODEL_PROVIDER_ONLY` | Optional. OpenRouter hosts the model is restricted to, comma-separated (e.g. `sail-research/fp4`). Empty: OpenRouter picks the host. Only valid with an OpenRouter Provider.          |
| `MARKET_AI_OFF_PEAK_ONLY`    | Optional strict boolean, default `false`. Enable on API, scheduler and worker to defer market AI generation and translations during weekday Beijing time 09:00–12:00 and 14:00–18:00. |

With `MARKET_AI_OFF_PEAK_ONLY=true`, MCP/Skill overview jobs, their retries,
and MCP summary translations wait for the next off-peak window. The scheduler
stops adding these jobs at peak hours; already queued jobs are delayed without
using up their failure retry budget or occupying worker slots. Every outgoing
system-model HTTP attempt is checked, including SDK retries. Requests already
in flight may finish. Tenant model calls, provider activation and credentials
are unaffected. Times use UTC+8 regardless of the server timezone. Weekends run
all day; no public-holiday calendar is loaded, so holidays conservatively follow
the weekday rule. Turn the option off and restart to permit all-day calls;
jobs already delayed keep their recorded due time and resume then.

- The system model is `configured` when the named Provider exists in the active
  gateway configuration, declares `chat` and `json_schema` in `supports` and
  carries no credential headers in its definition, and the key and model are
  set. It is `ready` only when it is also enabled.
- It borrows only the Provider's non-secret definition (kind, base URL, headers,
  `supports`). It never uses that Provider's `*_API_KEY` or its `*_ENABLED`
  state: a Provider disabled for GLOBAL traffic can still lend its definition,
  and an empty `SYSTEM_MODEL_API_KEY` is never replaced by the global key.
- `SYSTEM_MODEL_PROVIDER_ONLY` becomes the route target's `providerRouting.only`,
  validated like a global gateway target's, so OpenRouter sends the request
  only to those hosts; there is no fallback to another host. Set with a Provider
  whose kind is not `openrouter`, or with an empty entry, the system model is
  not ready (`provider_routing_unsupported`, `provider_routing_invalid`). The
  hosts are part of the model identity, so changing them makes earlier
  overviews stale, like changing the model; when the setting is empty the
  identity is the same as without it.
- Calls run through the same builder as tenant calls, so the endpoint policy,
  model capability rules, adapters and retries are the same. The timeout is 120
  seconds and a call is retried twice.
- A call's thinking intent (overviews ask for thinking off) is carried out with
  the model's facts from the normalized model catalog: models.dev and LiteLLM,
  plus `config/model-overrides.json` and the file at `MODEL_OVERRIDES_PATH`.
  BYOK models take their facts from the same catalog, so this works whether or
  not the Provider is ready for GLOBAL traffic. A model the catalog does not
  list fails the call before any request; declare it in the overrides. On
  OpenRouter, "off" is sent as `reasoning: { effort: "none", exclude: true }`.
- While it is not ready, overview jobs are not queued and the market admin page
  shows exactly what is missing. Nothing falls back to another key or model.
  MCP servers are filed by keyword rules when they enter the catalog, whether
  the system model is ready or not; their AI overview brings AI categories
  later, except where a market admin chose the categories.
- Structured calls use strict JSON-schema output when the borrowed Provider
  declares `json_schema_strict` (the shipped OpenRouter definition does), with
  the automatic fallback described above.
- Nothing is billed or stored: no usage ledger, no generation records. Each
  call writes one `system_model.call` log line with the purpose, subject,
  Provider, model, status, duration, input, output and reasoning token counts,
  `costUsd` and `costSource`, but never the prompt, the output or the key.
  The cost follows the same per-call rule as tenant billing: the total the
  Provider reports (`provider_actual`; an OpenRouter BYOK call counts
  OpenRouter's fee plus the upstream charge on our own key), otherwise the
  model catalog's price for the token counts plus anything already charged
  (`price_book`); a missing price leaves `costUsd` out and says so in
  `costSource`. A structured call adds `structuredOutputMechanism`
  (`json_schema_strict`, `available_tool` or `native:<method>`) and, after a
  fallback, `structuredOutputFallbackReason`. Set a
  spending limit on the dedicated key at the Provider (for OpenRouter, on the
  key itself) and read its usage there.
- Changing the key takes an environment change and a restart. A synchronized
  gateway configuration change is picked up on the next call.
- `pnpm exec tsx src/scripts/smoke-system-model.ts` makes one real
  structured-output call with the current settings and prints the readiness,
  token usage and cost, never the key.
- `pnpm exec tsx src/scripts/smoke-mcp-overview.ts <identifier> [--dry-run]`
  generates one MCP server's AI overview through the overview engine and
  prints the three locales and the classification. Without `--dry-run` it
  publishes, as a forced regeneration would.

To use another site, declare it as a custom gateway in the global gateway
config and point `SYSTEM_MODEL_PROVIDER` at it. Keep it disabled for GLOBAL
traffic and out of catalog discovery so it serves only the system model, for
example AtlasCloud:

```json
{
  "slug": "atlascloud-system",
  "providerName": "atlascloud",
  "providerKind": "openai-compatible",
  "baseUrl": "https://api.atlascloud.ai/v1",
  "apiKeyEnv": "ATLASCLOUD_API_KEY",
  "activation": {
    "env": "ATLASCLOUD_ENABLED",
    "default": false
  },
  "supports": ["chat", "json_schema"],
  "modelCatalog": {
    "enabled": false
  }
}
```

Add `json_schema_strict` to its `supports` only if the site enforces strict
JSON schemas. Then set `SYSTEM_MODEL_PROVIDER=atlascloud`, the site's model id in
`SYSTEM_MODEL_NAME` and the site's key in `SYSTEM_MODEL_API_KEY`. Leave
`ATLASCLOUD_ENABLED` unset: `ATLASCLOUD_API_KEY` and `ATLASCLOUD_ENABLED` belong
to the gateway entry and take effect only if you also want the site for tenant
traffic; the system model never reads them.
