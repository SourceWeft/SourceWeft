import assert from "node:assert/strict";
import test from "node:test";
import { ContentClient } from "../src/content-client";
import { MemoryClient } from "../src/memory-client";

test("every memory route is reachable and ids are encoded", async () => {
  const calls: string[] = [];
  const record = (method: string) => async (path: string, body?: unknown) => {
    calls.push(
      body === undefined
        ? `${method} ${path}`
        : `${method} ${path} ${JSON.stringify(body)}`,
    );
    return {};
  };
  const http = {
    get: record("GET"),
    post: record("POST"),
    patch: record("PATCH"),
    put: record("PUT"),
    delete: record("DELETE"),
  } as never;
  const memory = new MemoryClient(http);
  const ws = "ws / one";
  const base = "/v1/workspaces/ws%20%2F%20one";

  await memory.list(ws);
  await memory.create(ws, { content: "x", scope: "user" });
  await memory.update(ws, "m/1", { scope: "workspace" });
  await memory.remove(ws, "m/1");
  await memory.restore(ws, "m/1");
  await memory.revert(ws, "m/1");
  await memory.clear(ws);
  await memory.setWorkspaceEnabled(ws, false);
  await new ContentClient(http).setThreadMemory(ws, "t/1", true);

  assert.deepEqual(calls, [
    `GET ${base}/memories`,
    `POST ${base}/memories {"content":"x","scope":"user"}`,
    `PATCH ${base}/memories/m%2F1 {"scope":"workspace"}`,
    `DELETE ${base}/memories/m%2F1`,
    `POST ${base}/memories/m%2F1/restore`,
    `POST ${base}/memories/m%2F1/revert`,
    `DELETE ${base}/memories`,
    `PUT ${base}/memory-settings {"enabled":false}`,
    `PUT ${base}/threads/t%2F1/memory {"enabled":true}`,
  ]);
});
