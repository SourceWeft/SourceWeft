# @sourceweft/sandbox-provider-floo

Supplies the `floo` sandbox provider to the host's sandbox runtime:
[Floo](https://getfloo.com) Sandboxes, isolated code-execution sandboxes
whose files live in a workspace (reading and editing them needs no
machine) and which attach a micro-VM only while a command runs.

## Enabling the provider

1. **Get a Floo API key** from your Floo account. Floo offers a 7-day free trial.

2. **Point the backend at it** (`apps/backend/.env` or deployment secrets):

   ```sh
   FLOO_API_KEY=<your Floo API key>
   SOURCEWEFT_SANDBOX_PROVIDER=floo
   ```

   Optional, with the defaults the Floo SDK itself uses:

   ```sh
   FLOO_API_URL=https://api.getfloo.com   # API base
   FLOO_ORG_ID=<org id>                   # only for a person's key that spans orgs
   FLOO_SANDBOX_APP=sourceweft            # app sandboxes are created on
   FLOO_SANDBOX_DOCKERFILE=<dockerfile>   # image; default is a Debian + Python image
   ```

3. Restart the backend. Rollback is `SOURCEWEFT_SANDBOX_PROVIDER=daytona`
   (or `cloudflare`): sandbox DB rows are provider-scoped, so switching
   never corrupts state.

## How it works

- **Registration.** `sourceweft.capability.json` declares the
  `sandbox_provider` host service; the backend's capability scan discovers
  it and `src/host-services.ts` returns the factory (reading only
  `FLOO_*` names, the ones Floo's own SDK reads, so the generic host never
  learns them). The factory is returned even when unconfigured;
  `getConfigurationStatus()` names what's missing.
- **Wire protocol.** Floo publishes a Python SDK (`floo-sandbox` on PyPI)
  and no TypeScript SDK, so this package implements the SDK's wire
  protocol directly in `src/floo-provider.ts`: one POST per call to
  `https://api.getfloo.com/v1/sandbox/<call>` with a Bearer key and a
  `Floo-Sandbox-Wire: 1` header, the body one JSON line of arguments plus
  the call's raw bytes, and the answer in the same shape.
- **Create.** Sandboxes are created on a named app (looked up with
  create-if-missing) from a Dockerfile image: the provider polls the
  `image` call until the image reports built, then calls `create` with
  the sandbox TTL and any labels (applied as tags).
- **Execute.** Commands run through `run` as `sh -lc <command>` and their
  output is drained with `output` polls until the service reports the
  command ended, carrying its exit code.
- **Files.** `read`/`write`/`mkdir` answer from the sandbox's workspace
  directly, so upload, download and mkdir are single calls, not shell
  commands.
- **Liveness.** The `session` call plus a `true` command: Floo's service
  knows whether a sandbox id exists, and a terminated or unknown id
  surfaces as `SANDBOX_NOT_FOUND_OR_EXPIRED`, which makes the sandbox
  manager expire the DB row and recreate, the existing recovery path.
- **Cancellation** is sandbox-scoped (the sandbox is terminated), as with
  the Daytona provider: this provider tracks no per-process handles
  across calls.

## Verification status

The wire shapes are read from the published `floo-sandbox` 0.2.0 Python
SDK source, and the unit tests drive the provider against a mock that
speaks that protocol. A live create/exec round trip with a real
`FLOO_API_KEY` has not been run yet and should be the first check after
enabling the provider.
