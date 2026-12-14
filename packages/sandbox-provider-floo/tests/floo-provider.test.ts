import {
  SandboxProviderError,
  SANDBOX_PROVIDER_ERROR_CODES,
} from "@sourceweft/builtin-tool-sandbox";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  FlooHttpError,
  FlooSandboxProvider,
  decodeWireChunks,
  mapFlooProviderError,
  resolveFlooNetworkPolicyOptions,
} from "../src/floo-provider";
import { createFlooSandboxProviderFactory } from "../src/provider-factory";

const API_KEY = "test-api-key";
const API_URL = "https://api.getfloo.com";

type RecordedCall = {
  name: string;
  args: Record<string, unknown>;
  payload: Uint8Array;
  headers: Record<string, string>;
};

type CallHandler = (
  args: Record<string, unknown>,
  payload: Uint8Array,
) => { fields: Record<string, unknown>; payload?: Uint8Array } | Response;

function packed(fields: Record<string, unknown>, payload?: Uint8Array) {
  const head = new TextEncoder().encode(`${JSON.stringify(fields)}\n`);
  const body = new Uint8Array(head.length + (payload?.length ?? 0));
  body.set(head, 0);
  if (payload) {
    body.set(payload, head.length);
  }
  return body;
}

/** A fetch stand-in that speaks the Floo wire protocol (JSON line + payload). */
function createMockFloo(handlers: Record<string, CallHandler>) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input);
    const name = url.slice(url.lastIndexOf("/") + 1);
    const raw = new Uint8Array(
      init?.body ? await new Response(init.body as BodyInit).arrayBuffer() : [],
    );
    const newline = raw.indexOf(0x0a);
    const args = JSON.parse(
      new TextDecoder().decode(raw.subarray(0, newline)),
    ) as Record<string, unknown>;
    const payload = raw.subarray(newline + 1);
    calls.push({
      name,
      args,
      payload,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    const handler = handlers[name];
    if (!handler) {
      return new Response("no such call", { status: 404 });
    }
    const result = handler(args, payload);
    if (result instanceof Response) {
      return result;
    }
    return new Response(packed(result.fields, result.payload) as BodyInit, {
      status: 200,
      headers: { "Content-Type": "application/octet-stream" },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function createProvider(fetchImpl: typeof fetch) {
  return new FlooSandboxProvider({
    apiKey: API_KEY,
    apiUrl: API_URL,
    maxOutputChars: 10_000,
    fetchImpl,
  });
}

describe("createSandbox", () => {
  test("looks up the app, waits for the image, creates and tags", async () => {
    const { calls, fetchImpl } = createMockFloo({
      app: () => ({ fields: { app_id: "app-1" } }),
      image: () => ({ fields: { built: true } }),
      create: () => ({ fields: { sandbox_id: "sb-1" } }),
      set_tags: () => ({ fields: {} }),
    });
    const provider = createProvider(fetchImpl);
    const created = await provider.createSandbox({
      ttlSeconds: 600,
      labels: { thread: "t-1" },
    });
    assert.deepEqual(created, { id: "sb-1" });
    assert.deepEqual(
      calls.map((call) => call.name),
      ["app", "image", "create", "set_tags"],
    );
    assert.deepEqual(calls[0]?.args, {
      name: "sourceweft",
      create_if_missing: true,
    });
    assert.equal(calls[2]?.args.app_id, "app-1");
    assert.equal(calls[2]?.args.timeout, 600);
    assert.deepEqual(calls[3]?.args, {
      sandbox_id: "sb-1",
      tags: { thread: "t-1" },
    });
    for (const call of calls) {
      assert.equal(call.headers.Authorization, `Bearer ${API_KEY}`);
      assert.equal(call.headers["Floo-Sandbox-Wire"], "1");
    }
  });

  test("polls the image call until the image reports built", async () => {
    let imagePolls = 0;
    const { fetchImpl } = createMockFloo({
      app: () => ({ fields: { app_id: "app-1" } }),
      image: () => ({ fields: { built: ++imagePolls >= 3 } }),
      create: () => ({ fields: { sandbox_id: "sb-1" } }),
    });
    const provider = createProvider(fetchImpl);
    await provider.createSandbox({ ttlSeconds: 60, labels: {} });
    assert.equal(imagePolls, 3);
  });
});

describe("execute", () => {
  test("drains run + output chunks and returns the exit code", async () => {
    const first = new TextEncoder().encode("hel");
    const rest = new TextEncoder().encode("lo\n");
    const { calls, fetchImpl } = createMockFloo({
      run: () => ({
        fields: { process_id: "p-1", chunks: [[1, first.length]], ended: false },
        payload: first,
      }),
      output: () => ({
        fields: {
          process_id: "p-1",
          chunks: [[1, rest.length]],
          ended: true,
          returncode: 3,
        },
        payload: rest,
      }),
    });
    const provider = createProvider(fetchImpl);
    const result = await provider.execute({
      providerSandboxId: "sb-1",
      command: "echo hello",
      cwd: "/workspace",
      timeoutMs: 5_000,
      maxOutputChars: 10_000,
    });
    assert.equal(result.output, "hello\n");
    assert.equal(result.exitCode, 3);
    assert.equal(result.truncated, false);
    assert.deepEqual(calls[0]?.args.args, [
      "sh",
      "-lc",
      "cd '/workspace' && echo hello",
    ]);
    assert.equal(calls[1]?.args.after, 1);
  });

  test("truncates output past maxOutputChars", async () => {
    const big = new TextEncoder().encode("x".repeat(50));
    const { fetchImpl } = createMockFloo({
      run: () => ({
        fields: {
          process_id: "p-1",
          chunks: [[1, big.length]],
          ended: true,
          returncode: 0,
        },
        payload: big,
      }),
    });
    const provider = new FlooSandboxProvider({
      apiKey: API_KEY,
      apiUrl: API_URL,
      maxOutputChars: 10,
      fetchImpl,
    });
    const result = await provider.execute({
      providerSandboxId: "sb-1",
      command: "cat big",
      timeoutMs: 5_000,
      maxOutputChars: 10,
    });
    assert.equal(result.truncated, true);
    assert.ok(result.output.startsWith("x".repeat(10)));
  });
});

describe("files", () => {
  test("upload, download and mkdir are single wire calls", async () => {
    const files = new Map<string, Uint8Array>();
    const { calls, fetchImpl } = createMockFloo({
      write: (args, payload) => {
        files.set(String(args.path), payload);
        return { fields: {} };
      },
      read: (args) => {
        const content = files.get(String(args.path));
        if (!content) {
          return {
            fields: { error: { raised: "OSError", errno: 2 } },
          };
        }
        return { fields: {}, payload: content };
      },
      mkdir: () => ({ fields: {} }),
    });
    const provider = createProvider(fetchImpl);
    await provider.uploadFile({
      providerSandboxId: "sb-1",
      sandboxPath: "/workspace/a.txt",
      content: new TextEncoder().encode("data"),
    });
    const downloaded = await provider.downloadFile({
      providerSandboxId: "sb-1",
      sandboxPath: "/workspace/a.txt",
    });
    assert.equal(new TextDecoder().decode(downloaded), "data");
    await provider.ensureDirectory({
      providerSandboxId: "sb-1",
      directory: "/workspace/out",
    });
    assert.deepEqual(
      calls.map((call) => call.name),
      ["write", "read", "mkdir"],
    );
    assert.deepEqual(calls[2]?.args, {
      sandbox_id: "sb-1",
      path: "/workspace/out",
      parents: true,
    });
    await assert.rejects(
      provider.downloadFile({
        providerSandboxId: "sb-1",
        sandboxPath: "/workspace/missing.txt",
      }),
      (error: unknown) =>
        error instanceof SandboxProviderError &&
        error.code === SANDBOX_PROVIDER_ERROR_CODES.fileMissing,
    );
  });
});

describe("liveness and delete", () => {
  test("getSandbox maps a NotFoundError answer to instance missing", async () => {
    const { fetchImpl } = createMockFloo({
      session: () => ({
        fields: {
          error: { raised: "NotFoundError", message: "no such sandbox" },
        },
      }),
    });
    const provider = createProvider(fetchImpl);
    await assert.rejects(
      provider.getSandbox("sb-gone"),
      (error: unknown) =>
        error instanceof SandboxProviderError &&
        error.code === SANDBOX_PROVIDER_ERROR_CODES.instanceMissing,
    );
  });

  test("deleteSandbox terminates the sandbox", async () => {
    const { calls, fetchImpl } = createMockFloo({
      terminate: () => ({ fields: { exit_code: 0 } }),
    });
    const provider = createProvider(fetchImpl);
    await provider.deleteSandbox("sb-1");
    assert.deepEqual(calls[0]?.args, { sandbox_id: "sb-1" });
  });
});

describe("error mapping and helpers", () => {
  test("HTTP 401 maps to authentication", () => {
    const mapped = mapFlooProviderError(
      new FlooHttpError(401, "create", "unauthorized"),
      "create",
    );
    assert.equal(mapped.code, SANDBOX_PROVIDER_ERROR_CODES.authentication);
  });

  test("wire AuthError maps to authentication", () => {
    const { fetchImpl } = createMockFloo({
      app: () => ({
        fields: { error: { raised: "AuthError", message: "bad key" } },
      }),
    });
    const provider = createProvider(fetchImpl);
    return assert.rejects(
      provider.createSandbox({ ttlSeconds: 60, labels: {} }),
      (error: unknown) =>
        error instanceof SandboxProviderError &&
        error.code === SANDBOX_PROVIDER_ERROR_CODES.authentication,
    );
  });

  test("network policies translate to Floo network messages", () => {
    assert.deepEqual(resolveFlooNetworkPolicyOptions(undefined), {});
    assert.deepEqual(resolveFlooNetworkPolicyOptions("block-all"), {
      network: { blocked: true },
    });
    const github = resolveFlooNetworkPolicyOptions("ingestion-github");
    assert.ok(
      Array.isArray(github.network?.cidrs) &&
        (github.network.cidrs as string[]).includes("140.82.112.0/20"),
    );
  });

  test("decodeWireChunks concatenates chunk payloads in order", () => {
    const payload = new TextEncoder().encode("abcd");
    const output = decodeWireChunks({
      fields: { chunks: [[1, 2], [2, 2]] },
      payload,
    });
    assert.equal(output, "abcd");
  });
});

describe("factory", () => {
  test("reports FLOO_API_KEY missing when unconfigured", () => {
    const factory = createFlooSandboxProviderFactory({
      apiKey: "",
      apiUrl: "",
      maxOutputChars: 1_000,
    });
    const status = factory.getConfigurationStatus();
    assert.equal(factory.id, "floo");
    assert.equal(status.configured, false);
    assert.deepEqual(status.missing, ["FLOO_API_KEY"]);
  });

  test("constructor refuses an empty API key", () => {
    assert.throws(
      () =>
        new FlooSandboxProvider({ apiKey: "", maxOutputChars: 1_000 }),
      /FLOO_API_KEY is required/,
    );
  });
});
