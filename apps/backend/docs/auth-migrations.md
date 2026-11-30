# Better Auth migrations

SourceWeft targets Better Auth 1.7.2. The first release uses the 1.7 schema as
its clean baseline: there is no supported 1.6 account, OAuth client, consent, or
token backfill. Rebuild disposable pre-release databases instead of applying a
data-preserving 1.6-to-1.7 migration.

SourceWeft uses two database migration owners in the backend:

- Better Auth owns its auth and plugin schema through the Better Auth CLI.
- Drizzle owns the application schema in `src/shared/db/schema.ts`.

Do not add Better Auth tables such as `"user"`, `session`, `account`,
`organization`, plugin tables, or plugin-owned auth columns to the Drizzle
schema. Keeping those objects under one owner avoids migration drift.

The CLI entrypoint is `src/modules/auth/auth.migration.ts`. It intentionally
declares the full Better Auth schema, including schema-bearing plugins that may
be runtime-gated in `src/modules/auth/auth.ts`. The migration entrypoint should
stay schema-focused: include schema-bearing plugins, but keep runtime email
handlers, webhook callbacks, onboarding hooks, and workspace side effects out of
migration mode.

## Optional commercial module

Both module states use the same migration command and shared schema. The current
commercial Auth factory returns no provider plugin: signed payment webhooks are
handled by the host. Migration never needs checkout credentials to register a
provider plugin. Retain historical billing/Auth tables and fields; disabling the
module is not a request to delete commercial data. Run migrations before enabling
features on an older database, and restart API, worker and scheduler together.

## Commands

Run auth migrations before Drizzle migrations:

```sh
pnpm --filter @sourceweft/backend migrate:auth
pnpm --filter @sourceweft/db db:migrate
```

The normal combined command runs these steps in that order:

```sh
pnpm --filter @sourceweft/backend db:migrate
```

`db:migrate`, and therefore the image's startup step, does not provision the
extension OAuth client: the side panel extension uses the web session. A client
that integrates through the extension OAuth contract must provision it by hand:

```sh
pnpm --filter @sourceweft/backend auth:provision-extension
```

That command acts only when `AUTH_EXTENSION_ID` or a
valid Chromium extension `AUTH_EXTENSION_REDIRECT_URI` resolves a 32-character
extension ID. Disabled deployments log the decision and do not create an OAuth
client. Enabled deployments create or strictly verify one public PKCE client
and its single protected-resource link; a policy mismatch fails the command and
is never overwritten silently.

`migrate:auth` uses the locally installed Better Auth CLI package, `auth`. Do
not use `pnpm dlx` for this path: the CLI version should come from
`package.json` and `pnpm-lock.yaml` together with the installed Better Auth
runtime packages.

## Plugin schema changes

Re-run auth migrations and generated schema verification after changing or
upgrading any of:

- `better-auth`
- `@better-auth/*`
- Better Auth plugins in `src/modules/auth/auth-config.ts`

Keep `better-auth`, the versioned `@better-auth/*` packages, and the `auth` CLI
on the same release. Packages with independent versioning, such as
`@better-auth/utils`, use the exact peer version selected by that release. The
lockfile must not retain a Better Auth 1.6 runtime or CLI instance.

Better Auth 1.7 replaces `validAudiences` with persisted protected resources.
SourceWeft seeds one resource identified by the canonical backend base URL and
enforces per-client resource links. The browser-extension auth contract exposes
that identifier through `/v1/auth/config`. Authorization codes and refresh
tokens may retain or narrow their authorized resources, but never widen them.

The Creem plugin persists subscription data and extends the Better Auth `user`
model while `persistSubscriptions` is enabled. In particular, it requires:

- `"user"."creemCustomerId"`
- `"user"."hadTrial"`
- `creem_subscription`

`hadTrial` is used by the Creem plugin for trial abuse prevention.

Do not patch these fields with Drizzle migrations. If a Better Auth plugin adds
or changes auth-owned schema, update `src/modules/auth/auth.migration.ts` or the
shared factory so the Better Auth CLI sees that plugin, then run
`migrate:auth`.

## Business migrations

Drizzle migrations may depend on auth-owned tables through foreign keys, but
they should not create or alter Better Auth-owned tables, plugin tables, or
auth-owned columns. When replacing a unique index or constraint referenced by a
Drizzle-owned foreign key, the migration must explicitly drop the dependent
foreign key, replace the index or constraint, and recreate the foreign key in
the same migration.

Billing data backfills are not part of the main auth migration chain. If a
deployment needs to preserve or reshape existing billing data, add that as an
explicit, auditable compatibility migration or an operator-run backfill with its
own verification steps. Do not hide billing data rewrites inside Better Auth
schema migrations.

## Fresh rebuild

A fresh database rebuild should run auth migrations first and Drizzle
migrations second:

```sh
pnpm --filter @sourceweft/backend migrate:auth
pnpm --filter @sourceweft/db db:migrate
```

The backend `db:migrate` script already chains both steps, so it is the
normal single command once the database is reachable.

Postgres must have the `pgvector` extension available to the application
database user before applying the historical Drizzle baseline, because the
baseline creates `vector`-typed columns. The explicit pgvector guard migration is
kept as an idempotent later migration for existing environments, but it cannot
run before the historical baseline.

## Verification

After auth migrations, verify the active database schema directly in Postgres
or by running an email/password sign-up flow in an environment where the Creem
runtime plugin is enabled.

```sh
pnpm --filter @sourceweft/backend auth:generate --output /tmp/sourceweft-auth-schema.sql
pnpm --filter @sourceweft/backend migrate:auth
pnpm --filter @sourceweft/db db:migrate
pnpm --filter @sourceweft/backend auth:provision-extension
pnpm --filter @sourceweft/backend auth:provision-extension
pnpm --filter @sourceweft/backend migrate:auth
pnpm --filter @sourceweft/backend check-types
```

When auth schema drift exists, the generated schema should include
`"user"."creemCustomerId"`, `"user"."hadTrial"`, `creem_subscription`,
`oauthResource`, `oauthClientResource`, and resource columns on OAuth token and
consent tables whenever their plugins are enabled. When the database is already
current, `auth:generate` reports that the schema is up to date; in that case,
verify those objects directly in Postgres. The second provisioning run must be
a strict no-op, and the final `migrate:auth` run must report that no migrations
are needed.
