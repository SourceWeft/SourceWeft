# Deploy the published image

[English](README.md) | [Simplified Chinese](README.zh-CN.md)

This is a Docker-only installation: no host Node.js, Rust, image rebuild or external
file-storage service is required. Use Docker Engine/Desktop with Compose v2.24+
and a POSIX shell (Linux/macOS or WSL). The single gateway exposes the Web and API
at one origin. PostgreSQL, Redis and the default SeaweedFS S3 service are private
Compose services with project-scoped persistent volumes.

## Fresh installation

Download the `sourceweft-selfhost-vX.Y.Z.tar.gz` asset from the chosen GitHub
Release and extract it. It contains this `docker/` directory. Alternatively,
checkout the same release tag in Git; do not mix main's Compose with an older image.
Run from the directory containing `docker/`:

```sh
VERSION=v0.3.0-rc.3 # replace with the release you downloaded
IMAGE=ghcr.io/sourceweft/sourceweft:$VERSION
docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
  -e SOURCEWEFT_IMAGE="$IMAGE" -v "$PWD/docker:/config" "$IMAGE" \
  /app/docker/init-config.mjs /config
docker compose --env-file docker/.env -f docker/docker-compose.yml up -d --wait --wait-timeout 300
```

The initializer writes `.env` with independent random database, storage, auth and
encryption secrets. It refuses to overwrite an existing `.env`. Do not run it on
an existing installation and do not rotate the model encryption secret casually.

Open **http://localhost:3000**, register and sign in. The migration and bucket
initialization must finish before the API/worker start (see
[Database migrations](#database-migrations)). This starts the application
without mail/OAuth/payment/model accounts. To use chat and embedding-dependent
indexing, configure a model provider (for example OPENROUTER_ENABLED plus its key)
or an authorized BYOK model. Missing models are not silently substituted.
The private upload bucket is separate from the optional PUBLIC_S3_* bucket used
for public blog assets.

## Change address or port

Edit `docker/.env`, then repeat the same `up` command. No image rebuild is needed.

```dotenv
WEB_PORT=8080
# Blank means http://localhost:WEB_PORT. For access by hostname/IP, set its origin:
PUBLIC_WEB_BASE_URL=https://notes.example.com
# Leave blank to use the same origin; set only for an explicitly separate API.
PUBLIC_API_BASE_URL=
```

Only the gateway port is published. An external HTTPS proxy can forward to it;
keep the public URL consistent with the browser's origin. SSE buffering is disabled
and WebSocket Upgrade is forwarded by the bundled gateway. `INTERNAL_API_BASE_URL`
is `http://api:3001` inside the Web container, independently of public addresses.

## Agent run limits

`SOURCEWEFT_AGENT_MAX_STEPS` defaults to `400` working steps and
`SOURCEWEFT_AGENT_CLOSING_STEPS` defaults to `40` additional tool-enabled closing
steps for each root or child agent run. One logical model decision and its complete
tool batch count as one step; parallel tools and tool retries do not each consume
another step. Root and child budgets are independent: 440 is not a task-tree total.
Auxiliary model calls and retries remain metered by the existing gateway.

After working steps, the current authorized tool batch finishes and the agent
enters closing to verify, repair, save and publish the existing delivery. Existing
authorization and publication checks remain; closing cannot start new delegated
tasks or expand the available tool identities. A child already requested by the
last working batch retains its independent budget. Natural completion in either
stage ends normally. After closing is exhausted, the last tool batch finishes,
followed by at most one same-model summary with tools disabled. A summary does not
mark an unpublished report as delivered. Summary failure remains explicit and
preserves saved progress. A new message in the same conversation starts a new
budget; retry and approval resume retain their original policy and counters.

Both settings accept positive decimal safe integers and their sum must be safe;
explicit empty or invalid values fail startup. Remove `SOURCEWEFT_AGENT_TOOL_CALL_RUN_LIMIT` and
`SOURCEWEFT_AGENT_TOOL_CALL_THREAD_LIMIT` from existing `.env` files: either
retired variable triggers a migration error, even when the new setting is also
present. Historical checkpoint tool counts are preserved but are not converted
into steps or used as a lifetime conversation limit.

## Optional services

- External S3: set `COMPOSE_PROFILES=` to disable bundled storage, set `S3_ENDPOINT`,
  `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and path-style
  policy. Set `S3_CREATE_BUCKET=false` for a pre-created bucket. Initialization
  verifies it and fails explicitly if missing or unauthorized.
- `SOURCE_UPLOAD_MODE=proxy` is the default: upload, source preview and download go
  through the API. Direct mode requires a browser-reachable S3 endpoint and bucket
  CORS. Both modes require a private bucket.
- External PostgreSQL: set a complete `DATABASE_URL` and stop/override the bundled
  Postgres service only after explicitly arranging that external dependency. In
  the default stack, leave DATABASE_URL blank: the entrypoint URL-encodes DB_*.
  DB_* initializes a fresh database; rotating an existing database password also
  requires changing the database role password, not only the environment file.
- OAuth, mail, public blog storage, OCR, sandbox and commercial billing are opt-in;
  their variables are documented in `.env.example`. Public Google One Tap settings
  use `PUBLIC_GOOGLE_ONE_TAP_*` and are injected at runtime.
- Web search/fetch uses AnyCrawl (`ANYCRAWL_API_KEY`) or DeepSeek. Set
  `WEB_PROVIDER=deepseek` to use DeepSeek with `DEEPSEEK_WEB_API_KEY`, or
  `DEEPSEEK_API_KEY` when that is empty. A key alone never selects a provider,
  and a selected provider without its key never falls back to the other one.
  Without a configured provider, ordinary model chat remains available;
  explicit web-tool invocations report an unconfigured provider. DeepSeek
  charges $0.75 per 1,000 successful search or fetch requests, limits an
  account to 100 search and 25 fetch requests per second, and has no
  browser-rendering fallback.

## Inspect, stop and restart

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yml ps -a
docker compose --env-file docker/.env -f docker/docker-compose.yml logs --tail=100 migrate storage-init api worker
curl -f http://localhost:3000/v1/health
docker compose --env-file docker/.env -f docker/docker-compose.yml down
# Repeat up to restart; data volumes remain.
```

`down` keeps data. **`down -v` deletes this instance's data** and is only for an
explicit disposable reset. Health HTTP 200 is not a replacement for testing a
login, file upload and model response.

On `down` or `restart`, the worker takes no new jobs and waits up to
`WORKER_SHUTDOWN_DRAIN_SECONDS` (45 by default) for its running chat replies
and jobs to finish; new messages wait in the queue until it is back. To change
the limit, change `WORKER_SHUTDOWN_DRAIN_SECONDS` and the worker's
`stop_grace_period` in `docker-compose.yml` together, keeping the grace period
at least 15 seconds longer: after the limit the worker still needs up to 13
seconds to interrupt replies and hand jobs back. If Docker reaches the grace
period first and kills the worker, replies cut at that moment get no restart
notice and show as in progress until stale-run recovery clears them.

## Health checks

For an external monitor, the API also answers `GET /v1/health/ready`: it pings
the database and reads one public catalog entry, each under a time budget, and
returns 200 with each check's duration, or 503 naming the checks that failed.
Give the monitor its own request timeout (10 seconds is enough): a process
that is fully stalled cannot answer at all. The container health checks do not
use this endpoint.

The API answers `GET /v1/health` on port 3001 and the Web server `GET /` on
port 3000. The worker and scheduler have no HTTP port; they renew a heartbeat
while healthy, and this command checks it (exit 0 when healthy):

```sh
node /app/apps/backend/dist/launch.js health worker     # or: health scheduler
```

Compose already uses it. On other platforms, run it as a container-command
health check (for example Kubernetes `exec` probes). It needs no database or
network access. A worker is healthy while its event loop runs and its queue
workers are running; a scheduler, while no tick has been stuck for 10 minutes.
A database or Redis outage alone does not fail it, since a restart would not
help.

## Database migrations

Every container applies pending migrations in the image entrypoint before its
command starts, one container at a time under a PostgreSQL lock; the others
wait and then start. The `migrate` service runs the same step on its own first.
A failed migration stops the container; read its logs. When migrations run
elsewhere (for example a database account without DDL rights), set
`MIGRATION_ENABLED=false`: containers then refuse to start while any migration
is pending. See [apps/backend/docs/database-migrations.md](../apps/backend/docs/database-migrations.md).

## Upgrade

1. Stop writes and back up PostgreSQL plus the S3 volume using your normal snapshot
   tooling; preserve `.env` and the encryption secret with the backup.
2. Download the matching new release's Compose files. Preserve the existing `.env`;
   compare new `.env.example` entries instead of regenerating it.
3. Change SOURCEWEFT_IMAGE to the exact new tag, run `docker compose ... pull`, then
   the same `up -d --wait` command. Migration failure blocks API startup; inspect its
   logs before proceeding.
4. Verify login, existing files and chats. If reverting after a schema migration,
   restore the compatible database/storage backup along with the previous image.
   Merely downgrading the image is not a database rollback.

## Existing fixed volumes

Older Compose used `sourceweft-postgres` and `sourceweft-redis`. To retain those
volumes explicitly during upgrade, add the supplied override to **every** command:

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yml \
  -f docker/compose.legacy-volumes.yml up -d --wait
```

That override declares the old volumes external and fails if they do not exist.
Do not use it for a fresh installation or a second instance. New instances can
use `-p another-instance`, a separate config directory and another WEB_PORT; their
volumes will remain independent.

## Automated contract

CI builds the universal image, initializes the shipped template, starts the real
Compose stack with fresh project volumes, and tests registration/login, private
file ingestion/download, chat streaming/cancellation and restart on another port.
The model is an explicitly declared test-only OpenAI-compatible fixture; auth,
PostgreSQL, Redis, S3, gateway and application services are real. This is not a
claim of testing an external model provider's quality.
