import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// Relative imports need real files, not data URLs.
const out = mkdtempSync(join(tmpdir(), "tab-group-"));
after(() => rmSync(out, { recursive: true, force: true }));
writeFileSync(join(out, "package.json"), '{"type":"module"}');
for (const name of ["tab-group", "control-state"]) {
  const source = readFileSync(
    new URL(`../lib/${name}.ts`, import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  writeFileSync(
    join(out, `${name}.js`),
    outputText.replace(/(from\s+"\.{1,2}\/[^"]+)"/g, '$1.js"'),
  );
}
const { createTabGroup } = await import(
  pathToFileURL(join(out, "tab-group.js")).href
);

const memoryArea = () => {
  const stored = {};
  return {
    get: async (key) => ({ [key]: stored[key] }),
    set: async (items) => void Object.assign(stored, items),
    remove: async (key) => void delete stored[key],
  };
};

/** One window with the user's own tabs; records what the marker code runs. */
function fakeChrome() {
  const tabs = new Map(
    [7, 8].map((id) => [id, { id, url: `https://example.com/${id}` }]),
  );
  const unmarked = [];
  globalThis.chrome = {
    storage: { session: memoryArea() },
    tabs: {
      get: async (id) => tabs.get(id),
      group: async ({ tabIds }) => {
        for (const id of tabIds) tabs.get(id).groupId = 1;
        return 1;
      },
      remove: async (id) => void tabs.delete(id),
    },
    tabGroups: { get: async () => ({}), update: async () => ({}) },
    scripting: {
      executeScript: async ({ target, func }) => {
        if (func) unmarked.push(target.tabId);
      },
    },
  };
  return { tabs, unmarked };
}

test("Stop on a handed-over tab no chat has claimed lets go of it", async () => {
  const { tabs, unmarked } = fakeChrome();
  const group = createTabGroup(memoryArea());
  await group.adopt(7);

  assert.equal(await group.stopFromMarker(7), null);
  assert.equal(await group.hasRecord(7), false);
  assert.deepEqual(unmarked, [7]);
  assert.equal(tabs.has(7), true);
  assert.deepEqual(await group.list("chat-a"), []);
  assert.deepEqual(await group.resolve(7, "chat-a"), { ok: false });
});

test("Stop on a claimed tab names its chat and keeps the record", async () => {
  const { unmarked } = fakeChrome();
  const group = createTabGroup(memoryArea());
  await group.adopt(7);
  await group.adopt(8);
  await group.resolve(7, "chat-a");

  assert.equal(await group.stopFromMarker(7), "chat-a");
  assert.equal(await group.hasRecord(7), true);
  assert.equal(await group.hasRecord(8), true);
  assert.deepEqual(unmarked, []);
  assert.equal(await group.stopFromMarker(99), null);
});
