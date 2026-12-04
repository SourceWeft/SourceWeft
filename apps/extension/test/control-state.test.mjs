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

const {
  allowSite,
  allowSiteOnce,
  blockSite,
  clearThreadRun,
  clearThreadRuns,
  hasActiveRun,
  noteCall,
  readOnceSites,
  readSiteLists,
  readStoppedThreads,
  reconcilePairedUser,
  runIdOf,
  saveStoppedThreads,
} = await load("../lib/control-state.ts");

function memoryArea() {
  const items = new Map();
  return {
    items,
    async get(key) {
      return items.has(key) ? { [key]: structuredClone(items.get(key)) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values))
        items.set(key, structuredClone(value));
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

test("runIdOf is the call id prefix before the first colon", () => {
  assert.equal(runIdOf("run-7:tool-3"), "run-7");
  assert.equal(runIdOf("run-7:tool-3:extra"), "run-7");
  // No colon: the whole id is the run.
  assert.equal(runIdOf("lonely"), "lonely");
});

test("a thread's first call starts an active run; run_end ends it", async () => {
  const session = memoryArea();
  assert.equal(await hasActiveRun(session, "t1"), false);
  await noteCall(session, "t1", "runA");
  assert.equal(await hasActiveRun(session, "t1"), true);
  // Another thread is independent.
  assert.equal(await hasActiveRun(session, "t2"), false);
  await clearThreadRun(session, "t1");
  assert.equal(await hasActiveRun(session, "t1"), false);
});

test("a call with a new runId drops that thread's once grants", async () => {
  const session = memoryArea();
  await noteCall(session, "t2", "runZ");
  await allowSiteOnce(session, "t2", "https://b.example");
  // Grants accrue during run A; a later call of the same run keeps them.
  await noteCall(session, "t1", "runA");
  await allowSiteOnce(session, "t1", "https://a.example");
  await allowSiteOnce(session, "t1", "https://c.example");
  await noteCall(session, "t1", "runA");
  assert.deepEqual(await readOnceSites(session, "t1"), [
    "https://a.example",
    "https://c.example",
  ]);
  // A call under a new runId (a lost run_end) drops this thread's grants only.
  await noteCall(session, "t1", "runB");
  assert.deepEqual(await readOnceSites(session, "t1"), []);
  assert.deepEqual(await readOnceSites(session, "t2"), ["https://b.example"]);
  assert.equal(await hasActiveRun(session, "t1"), true);
});

test("clearThreadRuns forgets every active run", async () => {
  const session = memoryArea();
  await noteCall(session, "t1", "runA");
  await noteCall(session, "t2", "runB");
  await clearThreadRuns(session);
  assert.equal(await hasActiveRun(session, "t1"), false);
  assert.equal(await hasActiveRun(session, "t2"), false);
});

test("pairing a different account clears the allow list only", async () => {
  const local = memoryArea();
  await allowSite(local, "https://keep.example");
  await blockSite(local, "ads.example");
  await saveStoppedThreads(local, new Set(["t1"]));

  // First pairing records the account and clears nothing.
  await reconcilePairedUser(local, "user-1");
  assert.deepEqual((await readSiteLists(local)).allowed, [
    "https://keep.example",
  ]);

  // Re-pairing the same account changes nothing.
  await reconcilePairedUser(local, "user-1");
  assert.deepEqual((await readSiteLists(local)).allowed, [
    "https://keep.example",
  ]);

  // Pairing a different account clears the always-allow list; block list and
  // stopped threads stay.
  await reconcilePairedUser(local, "user-2");
  const lists = await readSiteLists(local);
  assert.deepEqual(lists.allowed, []);
  assert.deepEqual(lists.blocked, ["ads.example"]);
  assert.deepEqual(await readStoppedThreads(local), ["t1"]);
});
