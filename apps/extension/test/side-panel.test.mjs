import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

async function load(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
}

const { nextFrameState, isReadyMessage } = await load("../lib/frame-state.ts");
const { targets } = await load("../lib/targets.ts");

test("only the framed app's own message marks the panel ready", () => {
  const frame = {};
  const expected = { origin: "https://web.example", frame };
  const message = {
    origin: "https://web.example",
    source: frame,
    data: { type: "sourceweft:ready", version: 1 },
  };
  assert.equal(isReadyMessage(message, expected), true);
  for (const wrong of [
    { ...message, origin: "https://evil.example" },
    { ...message, source: {} },
    { ...message, data: { type: "other" } },
    { ...message, data: null },
  ])
    assert.equal(isReadyMessage(wrong, expected), false);
});

test("a load that never reports ready fails and can be retried", () => {
  assert.equal(nextFrameState("loading", "timeout"), "failed");
  assert.equal(nextFrameState("failed", "load"), "loading");
  assert.equal(nextFrameState("ready", "timeout"), "ready");
});

test("going offline keeps a running app and reloads a missing one", () => {
  assert.equal(nextFrameState("ready", "offline"), "ready");
  assert.equal(nextFrameState("loading", "offline"), "offline");
  assert.equal(nextFrameState("offline", "online"), "loading");
});

test("the build may reach exactly the web and API hosts", () => {
  assert.deepEqual(
    targets({
      VITE_WEB_BASE_URL: "https://example.com",
      VITE_API_BASE_URL: "https://api.example.com",
    }).hostPermissions,
    ["https://example.com/*", "https://api.example.com/*"],
  );
  assert.deepEqual(targets({}).hostPermissions, ["http://localhost/*"]);
  assert.equal(targets({}).appUrl, "http://localhost:3000/dashboard");
});
