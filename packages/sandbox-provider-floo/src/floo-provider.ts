import {
  SandboxProviderError,
  SANDBOX_PROVIDER_ERROR_CODES,
  isSandboxInstanceMissingError,
  redactSandboxText,
} from "@sourceweft/builtin-tool-sandbox";
import type { ExecuteResponse } from "deepagents";
import type {
  SandboxNetworkPolicy,
  SandboxProvider,
  SandboxProviderPathPolicy,
} from "@sourceweft/builtin-tool-sandbox";

/**
 * Provider for Floo Sandboxes (https://getfloo.com).
 *
 * Floo has no TypeScript SDK; its published client is the Python package
 * `floo-sandbox`, whose wire protocol this file implements directly, field
 * for field, from that package's source (floo-sandbox 0.2.0, `carrier.py`
 * and `wire.py`):
 *
 * - One HTTPS POST per call to `{apiUrl}/v1/sandbox/<call>`, signed in with
 *   `Authorization: Bearer <FLOO_API_KEY>`, header `Floo-Sandbox-Wire: 1`,
 *   and `X-Floo-Org-Id: <FLOO_ORG_ID>` when an org is named.
 * - The request body is one line of JSON (the call's arguments) followed by
 *   the raw bytes the call carries (a file's content, or nothing). The
 *   answer comes back in the same shape; an answer whose JSON carries an
 *   `error` field is the service raising that error (`{raised, message}`,
 *   or `{raised: "OSError", errno}` for filesystem refusals).
 * - A sandbox is created on a named app (`app` call, create-if-missing)
 *   from a Dockerfile image: the `image` call is polled until it reports
 *   `built`, then `create` starts the sandbox and returns its id.
 * - Commands go through `run` (argv, workdir, env, timeout in seconds) and
 *   their output is drained with `output` polls: each answer carries
 *   `chunks` as `[fd, byteCount]` pairs over the payload bytes, an `ended`
 *   flag, and, on the final answer, the command's `returncode`.
 * - Files need no machine on Floo: `read`/`write`/`mkdir`/`lookup` answer
 *   from the sandbox's workspace directly, which is why upload, download
 *   and mkdir here are single calls rather than shell commands.
 *
 * Liveness is the `session` call plus a `true` command, not a stamp file:
 * unlike Cloudflare's lazy get-or-create, Floo's service knows whether a
 * sandbox id exists, and a terminated or unknown id raises NotFoundError.
 *
 * Not yet verified against a live Floo account (no key was available when
 * this was written): the wire shapes above are read from the published
 * Python SDK, but the first live run should confirm create/exec round
 * trips. The `fetchImpl` option is the test seam the unit tests use.
 */

export const FLOO_SANDBOX_PATH_POLICY: SandboxProviderPathPolicy =
  Object.freeze({
    workspaceRoot: "/workspace",
    defaultCwd: "/workspace",
    prepareTargetRoots: Object.freeze(["/workspace/input", "/workspace"]),
    collectSourceRoots: Object.freeze(["/workspace/output", "/workspace"]),
    readWriteRoots: Object.freeze(["/workspace"]),
  });

/**
 * The SDK's `Image.debian_slim()` for Python 3.12 (floo-sandbox's
 * `image.py`), used when FLOO_SANDBOX_DOCKERFILE is not set: a sandbox
 * with no explicit image gets the same default a Python caller gets.
 */
export const DEFAULT_FLOO_DOCKERFILE = [
  "FROM python:3.12-slim-trixie",
  "RUN apt-get update",
  "RUN apt-get install -y gcc gfortran build-essential",
  "RUN pip install --upgrade pip wheel uv",
  "RUN echo 'debconf debconf/frontend select Noninteractive' | debconf-set-selections",
  "",
].join("\n");

export const DEFAULT_FLOO_API_URL = "https://api.getfloo.com";
export const DEFAULT_FLOO_APP_NAME = "sourceweft";

/** Wire protocol version, as the SDK sends it (`Floo-Sandbox-Wire` header). */
export const FLOO_WIRE_VERSION = 1;

/** How long one `output` poll asks the service to wait for more output. */
const OUTPUT_POLL_SECONDS = 20;
/** `image` polls ask the service to wait this long per call while building. */
const IMAGE_POLL_SECONDS = 20;
/** Upper bound on `image` polls before create gives up (builds take minutes). */
const IMAGE_BUILD_MAX_POLLS = 90;

export type FlooProviderOperation =
  | "create"
  | "get"
  | "delete"
  | "execute"
  | "upload"
  | "download"
  | "mkdir";

export type FlooSandboxProviderOptions = {
  apiKey: string;
  /** Defaults to https://api.getfloo.com (the SDK's FLOO_API_URL). */
  apiUrl?: string;
  /** Optional org the calls act in (the SDK's FLOO_ORG_ID). */
  orgId?: string;
  /** App sandboxes are created on; created if missing. Default "sourceweft". */
  appName?: string;
  /** Dockerfile text for the sandbox image; defaults to DEFAULT_FLOO_DOCKERFILE. */
  dockerfile?: string;
  maxOutputChars: number;
  /** Test seam; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

/** An HTTP failure from Floo's API, carrying the status the mapper keys on. */
export class FlooHttpError extends Error {
  constructor(
    readonly status: number,
    readonly operation: FlooProviderOperation,
    detail: string,
  ) {
    super(`floo api responded ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "FlooHttpError";
  }
}

/** An error the sandbox service raised, as it travelled in an answer's `error` field. */
export class FlooWireError extends Error {
  constructor(
    readonly raised: string,
    message: string,
    readonly errno?: number,
  ) {
    super(message);
    this.name = "FlooWireError";
  }
}

type WireAnswer = {
  fields: Record<string, unknown>;
  payload: Uint8Array;
};

function errorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "";
}

function errorDiagnostic(error: unknown) {
  return redactSandboxText(errorMessage(error)).slice(0, 200);
}

export function mapFlooProviderError(
  error: unknown,
  operation: FlooProviderOperation,
) {
  if (error instanceof SandboxProviderError) {
    return error;
  }
  const message = errorMessage(error).toLowerCase();
  const status = error instanceof FlooHttpError ? error.status : null;
  const raised =
    error instanceof FlooWireError ? error.raised : "";
  const errno = error instanceof FlooWireError ? error.errno : undefined;

  if (raised === "AuthError" || status === 401 || status === 403) {
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.authentication,
      "SANDBOX_PROVIDER_AUTH_FAILED: sandbox provider authentication failed. Check sandbox provider credentials and API URL.",
      operation,
      error,
    );
  }

  // Filesystem ENOENT travels as {raised: "OSError", errno: 2}.
  if (errno === 2 || raised === "SandboxFilesystemNotFoundError") {
    if (operation === "download") {
      return new SandboxProviderError(
        SANDBOX_PROVIDER_ERROR_CODES.fileMissing,
        "SANDBOX_FILE_NOT_FOUND: requested sandbox file was not found.",
        operation,
        error,
      );
    }
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.instanceMissing,
      "SANDBOX_NOT_FOUND_OR_EXPIRED: sandbox was not found or has expired. Retry the operation to create a fresh sandbox.",
      operation,
      error,
    );
  }

  if (
    raised === "NotFoundError" ||
    (status === 404 && (operation === "get" || operation === "delete"))
  ) {
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.instanceMissing,
      "SANDBOX_NOT_FOUND_OR_EXPIRED: sandbox was not found or has expired. Retry the operation to create a fresh sandbox.",
      operation,
      error,
    );
  }

  if (status === 404 && operation === "download") {
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.fileMissing,
      "SANDBOX_FILE_NOT_FOUND: requested sandbox file was not found.",
      operation,
      error,
    );
  }

  if (
    raised === "SandboxTimeoutError" ||
    raised === "TimeoutError" ||
    status === 408 ||
    status === 504 ||
    message.includes("timeout") ||
    message.includes("timed out")
  ) {
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.timeout,
      "SANDBOX_COMMAND_TIMEOUT: sandbox command exceeded the configured timeout.",
      operation,
      error,
    );
  }

  if (
    raised === "ResourceExhaustedError" ||
    raised === "ConnectionError" ||
    raised === "NotMadeError" ||
    raised === "NotTakenError" ||
    status === 429 ||
    (status !== null && status >= 500) ||
    message.includes("fetch failed") ||
    message.includes("network") ||
    message.includes("socket")
  ) {
    return new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.unavailable,
      "SANDBOX_NOT_READY_OR_UNHEALTHY: sandbox provider container is temporarily unavailable. Retry when the provider is available.",
      operation,
      error,
    );
  }

  const diagnostic = errorDiagnostic(error);
  return new SandboxProviderError(
    SANDBOX_PROVIDER_ERROR_CODES.unknown,
    `SANDBOX_PROVIDER_ERROR: sandbox provider ${operation} failed${
      diagnostic ? `: ${diagnostic}` : ""
    }. Check backend logs for provider diagnostics.`,
    operation,
    error,
  );
}

/**
 * Translate a platform network policy into Floo's `network` message
 * (floo-sandbox's `network.py`: `{blocked: true}`, or `{cidrs, domains}`).
 * `ingestion-github` reuses the GitHub ranges the Daytona provider records
 * for the same policy.
 */
export function resolveFlooNetworkPolicyOptions(
  policy: SandboxNetworkPolicy | undefined,
): { network?: Record<string, unknown> } {
  switch (policy) {
    case "block-all":
      return { network: { blocked: true } };
    case "ingestion-github":
      return {
        network: {
          cidrs: [
            "140.82.112.0/20",
            "143.55.64.0/20",
            "185.199.108.0/22",
            "192.30.252.0/22",
          ],
          domains: [
            "github.com",
            "codeload.github.com",
            "raw.githubusercontent.com",
          ],
        },
      };
    case "default":
    case undefined:
      return {};
    default: {
      const exhaustive: never = policy;
      throw new Error(`Unknown sandbox network policy: ${String(exhaustive)}`);
    }
  }
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Decode one `output`/`run` answer's chunks over its payload bytes, in order. */
export function decodeWireChunks(answer: WireAnswer): string {
  const chunks = answer.fields.chunks;
  if (!Array.isArray(chunks)) {
    return "";
  }
  const decoder = new TextDecoder();
  let output = "";
  let offset = 0;
  for (const chunk of chunks) {
    if (!Array.isArray(chunk) || typeof chunk[1] !== "number") {
      continue;
    }
    const size = chunk[1];
    output += decoder.decode(answer.payload.subarray(offset, offset + size), {
      stream: true,
    });
    offset += size;
  }
  output += decoder.decode();
  return output;
}

export class FlooSandboxProvider implements SandboxProvider {
  readonly id = "floo";
  readonly pathPolicy = FLOO_SANDBOX_PATH_POLICY;
  readonly cancellationScope = "sandbox" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private appIdPromise: Promise<string> | null = null;

  constructor(private readonly options: FlooSandboxProviderOptions) {
    if (!options.apiKey) {
      throw new Error("SANDBOX_NOT_CONFIGURED: FLOO_API_KEY is required.");
    }
    this.apiUrl = (options.apiUrl || DEFAULT_FLOO_API_URL).replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async createSandbox(input: {
    ttlSeconds: number;
    labels: Record<string, string>;
    networkPolicy?: SandboxNetworkPolicy;
    signal?: AbortSignal;
  }) {
    return this.withProviderErrorMapping("create", async () => {
      const appId = await this.appId();
      const dockerfile = this.options.dockerfile || DEFAULT_FLOO_DOCKERFILE;
      await this.waitForImageBuilt(dockerfile, input.signal);
      const answer = await this.call(
        "create",
        "create",
        {
          app_id: appId,
          timeout: input.ttlSeconds,
          dockerfile,
          ...resolveFlooNetworkPolicyOptions(input.networkPolicy),
        },
        undefined,
        input.signal,
      );
      const sandboxId = answer.fields.sandbox_id;
      if (typeof sandboxId !== "string" || !sandboxId) {
        throw new Error("floo create returned no sandbox id");
      }
      if (Object.keys(input.labels).length > 0) {
        await this.call("create", "set_tags", {
          sandbox_id: sandboxId,
          tags: input.labels,
        });
      }
      return { id: sandboxId };
    });
  }

  async getSandbox(providerSandboxId: string) {
    return this.withProviderErrorMapping("get", async () => {
      await this.call("get", "session", { sandbox_id: providerSandboxId });
      return { id: providerSandboxId };
    });
  }

  async checkSandboxHealth(providerSandboxId: string) {
    return this.withProviderErrorMapping("get", async () => {
      await this.getSandbox(providerSandboxId);
      const result = await this.executeSystem({
        providerSandboxId,
        command: "true",
        timeoutMs: 30_000,
        maxOutputChars: 256,
      });
      if (result.exitCode !== 0) {
        throw new SandboxProviderError(
          SANDBOX_PROVIDER_ERROR_CODES.unavailable,
          "SANDBOX_NOT_READY_OR_UNHEALTHY: sandbox health check command did not exit 0.",
          "get",
        );
      }
      return { id: providerSandboxId };
    });
  }

  async deleteSandbox(providerSandboxId: string) {
    return this.withProviderErrorMapping("delete", async () => {
      await this.call("delete", "terminate", {
        sandbox_id: providerSandboxId,
      });
    });
  }

  /** Floo kills individual processes, but this provider tracks none across calls, so cancellation is sandbox-scoped (as with Daytona). */
  async cancelExecution(input: {
    providerSandboxId: string;
    executionId: string;
    reason: "user_cancelled" | "timed_out";
  }) {
    try {
      await this.deleteSandbox(input.providerSandboxId);
    } catch (error) {
      if (!isSandboxInstanceMissingError(error)) {
        throw error;
      }
    }
    return { confirmed: true, mode: "sandbox" } as const;
  }

  async execute(input: {
    providerSandboxId: string;
    executionId?: string;
    command: string;
    cwd?: string;
    timeoutMs: number;
    maxOutputChars: number;
    signal?: AbortSignal;
  }) {
    return this.executeSystem(input);
  }

  async executeSystem(input: {
    providerSandboxId: string;
    executionId?: string;
    command: string;
    cwd?: string;
    timeoutMs: number;
    maxOutputChars: number;
    signal?: AbortSignal;
    idempotent?: boolean;
  }): Promise<ExecuteResponse> {
    return this.withProviderErrorMapping("execute", async () => {
      const command = input.cwd
        ? `cd ${shellQuote(input.cwd)} && ${input.command}`
        : input.command;
      const timeoutSeconds = Math.max(1, Math.ceil(input.timeoutMs / 1000));
      const started = await this.call(
        "execute",
        "run",
        {
          sandbox_id: input.providerSandboxId,
          args: ["sh", "-lc", command],
          workdir: null,
          env: {},
          timeout: timeoutSeconds,
        },
        undefined,
        input.signal,
      );
      const processId = started.fields.process_id;
      if (typeof processId !== "string" || !processId) {
        throw new Error("floo run returned no process id");
      }
      let output = decodeWireChunks(started);
      let taken = Array.isArray(started.fields.chunks)
        ? started.fields.chunks.length
        : 0;
      let ended = started.fields.ended === true;
      let returnCode: number | null =
        typeof started.fields.returncode === "number"
          ? started.fields.returncode
          : null;
      while (!ended) {
        input.signal?.throwIfAborted();
        const answer = await this.call(
          "execute",
          "output",
          {
            sandbox_id: input.providerSandboxId,
            process_id: processId,
            after: taken,
            seconds: OUTPUT_POLL_SECONDS,
          },
          undefined,
          input.signal,
        );
        output += decodeWireChunks(answer);
        taken += Array.isArray(answer.fields.chunks)
          ? answer.fields.chunks.length
          : 0;
        ended = answer.fields.ended === true;
        if (typeof answer.fields.returncode === "number") {
          returnCode = answer.fields.returncode;
        }
      }
      const truncated = output.length > input.maxOutputChars;
      return {
        output: truncated
          ? `${output.slice(0, input.maxOutputChars)}\n\n[output truncated]`
          : output,
        exitCode: returnCode,
        truncated,
      };
    });
  }

  async uploadFile(input: {
    providerSandboxId: string;
    sandboxPath: string;
    content: Uint8Array;
  }) {
    return this.withProviderErrorMapping("upload", async () => {
      await this.call(
        "upload",
        "write",
        {
          sandbox_id: input.providerSandboxId,
          path: input.sandboxPath,
          mode: null,
        },
        input.content,
      );
    });
  }

  async downloadFile(input: {
    providerSandboxId: string;
    executionId?: string;
    sandboxPath: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) {
    return this.withProviderErrorMapping("download", async () => {
      const answer = await this.call(
        "download",
        "read",
        { sandbox_id: input.providerSandboxId, path: input.sandboxPath },
        undefined,
        input.signal,
      );
      return Buffer.from(answer.payload);
    });
  }

  async ensureDirectory(input: {
    providerSandboxId: string;
    directory: string;
  }) {
    return this.withProviderErrorMapping("mkdir", async () => {
      await this.call("mkdir", "mkdir", {
        sandbox_id: input.providerSandboxId,
        path: input.directory,
        parents: true,
      });
    });
  }

  private appId(): Promise<string> {
    this.appIdPromise ??= this.call("create", "app", {
      name: this.options.appName || DEFAULT_FLOO_APP_NAME,
      create_if_missing: true,
    }).then((answer) => {
      const appId = answer.fields.app_id;
      if (typeof appId !== "string" || !appId) {
        throw new Error("floo app lookup returned no app id");
      }
      return appId;
    });
    return this.appIdPromise;
  }

  /** The SDK polls `image` until the service reports the image built. */
  private async waitForImageBuilt(dockerfile: string, signal?: AbortSignal) {
    for (let poll = 0; poll < IMAGE_BUILD_MAX_POLLS; poll += 1) {
      signal?.throwIfAborted();
      const answer = await this.call(
        "create",
        "image",
        { dockerfile, seconds: IMAGE_POLL_SECONDS },
        undefined,
        signal,
      );
      if (answer.fields.built === true) {
        return;
      }
    }
    throw new SandboxProviderError(
      SANDBOX_PROVIDER_ERROR_CODES.unavailable,
      "SANDBOX_NOT_READY_OR_UNHEALTHY: sandbox image did not finish building in time. Retry the operation to create a fresh sandbox.",
      "create",
    );
  }

  /**
   * One wire call: POST `{apiUrl}/v1/sandbox/<name>` with the JSON-line +
   * payload body the SDK's carrier sends, and parse the answer in the same
   * shape. An answer carrying an `error` field raises FlooWireError.
   */
  private async call(
    operation: FlooProviderOperation,
    name: string,
    args: Record<string, unknown>,
    payload?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<WireAnswer> {
    const head = new TextEncoder().encode(`${JSON.stringify(args)}\n`);
    const body = new Uint8Array(head.length + (payload?.length ?? 0));
    body.set(head, 0);
    if (payload) {
      body.set(payload, head.length);
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.apiKey}`,
      "Content-Type": "application/octet-stream",
      "User-Agent": "floo-sandbox",
      "Floo-Sandbox-Wire": String(FLOO_WIRE_VERSION),
    };
    if (this.options.orgId) {
      headers["X-Floo-Org-Id"] = this.options.orgId;
    }
    const response = await this.fetchImpl(`${this.apiUrl}/v1/sandbox/${name}`, {
      method: "POST",
      headers,
      // TS 5.9 types Uint8Array over ArrayBufferLike, which no longer
      // satisfies BodyInit's BufferSource; the runtime accepts it fine.
      body: body as BodyInit,
      signal,
    });
    const raw = new Uint8Array(await response.arrayBuffer());
    if (!response.ok) {
      const detail = new TextDecoder().decode(raw).slice(0, 200);
      throw new FlooHttpError(response.status, operation, detail);
    }
    const newline = raw.indexOf(0x0a);
    if (newline < 0) {
      throw new Error("floo answer carried no JSON line");
    }
    const fields = JSON.parse(
      new TextDecoder().decode(raw.subarray(0, newline)),
    ) as Record<string, unknown>;
    const error = fields.error;
    if (error && typeof error === "object") {
      const record = error as Record<string, unknown>;
      const raised = typeof record.raised === "string" ? record.raised : "";
      if (raised === "OSError" && typeof record.errno === "number") {
        throw new FlooWireError(raised, `OSError ${record.errno}`, record.errno);
      }
      throw new FlooWireError(
        raised,
        typeof record.message === "string" ? record.message : "floo call failed",
      );
    }
    return { fields, payload: raw.subarray(newline + 1) };
  }

  private async withProviderErrorMapping<T>(
    operation: FlooProviderOperation,
    fn: () => Promise<T>,
  ) {
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError") &&
        error.message.toLowerCase().includes("abort")
      ) {
        throw error;
      }
      throw mapFlooProviderError(error, operation);
    }
  }
}

export type FlooSandbox = { id: string };
