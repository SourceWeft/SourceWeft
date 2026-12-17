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
  addStoppedThread,
  allowSite,
  allowSiteOnce,
  blockSite,
  clearCredential,
  clearThreadRun,
  clearThreadRuns,
  hasActiveRun,
  isThreadStopped,
  migrateControlState,
  noteCall,
  readCredential,
  readOnceSites,
  readPermissionMode,
  readSiteLists,
  reconcilePairedUser,
  runIdOf,
  saveCredential,
  setPermissionMode,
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

  // Pairing a different account clears the always-allow list; the block list stays.
  await reconcilePairedUser(local, "user-2");
  const lists = await readSiteLists(local);
  assert.deepEqual(lists.allowed, []);
  assert.deepEqual(lists.blocked, ["ads.example"]);
});

test("a stop holds for its run only", async () => {
  const session = memoryArea();
  await noteCall(session, "t1", "turnA");
  await addStoppedThread(session, "t1");
  assert.equal(await isThreadStopped(session, "t1"), true);
  await clearThreadRun(session, "t1");
  await noteCall(session, "t1", "turnA"); // the same turn resumes after a pause
  assert.equal(await isThreadStopped(session, "t1"), true);
  await noteCall(session, "t1", "turnB");
  assert.equal(await isThreadStopped(session, "t1"), false);
});

test("stopping with no active run records nothing", async () => {
  const session = memoryArea();
  await addStoppedThread(session, "t1");
  assert.equal(await isThreadStopped(session, "t1"), false);
  // A run started afterwards is not retroactively stopped.
  await noteCall(session, "t1", "turnX");
  assert.equal(await isThreadStopped(session, "t1"), false);
});

const credentialOf = (userId) => ({ id: "d", userId, token: "t" });

test("new sites are not asked about by default; a choice persists", async () => {
  const local = memoryArea();
  assert.equal(await readPermissionMode(local), "skip");
  await saveCredential(local, credentialOf("user-1"));
  assert.equal(await readPermissionMode(local), "skip");
  await setPermissionMode(local, "ask");
  assert.equal(await readPermissionMode(local), "ask");
  await setPermissionMode(local, "skip");
  assert.equal(await readPermissionMode(local), "skip");
});

test("a browser connected when asking was the default keeps asking", async () => {
  const local = memoryArea();
  // As the earlier version left it: connected, with no mode recorded.
  await local.set({ browserCredential: credentialOf("user-1") });
  assert.equal(await readPermissionMode(local), "ask");
  // Connecting it again while connected does not change that.
  await saveCredential(local, credentialOf("user-1"));
  assert.equal(await readPermissionMode(local), "ask");
});

test("a choice to be asked outlives a disconnect and an account switch", async () => {
  const local = memoryArea();
  await reconcilePairedUser(local, "user-1");
  await saveCredential(local, credentialOf("user-1"));
  await setPermissionMode(local, "ask");
  await clearCredential(local);
  assert.equal(await readPermissionMode(local), "ask");
  await reconcilePairedUser(local, "user-2");
  await saveCredential(local, credentialOf("user-2"));
  assert.equal(await readPermissionMode(local), "ask");
});

test("an unreadable mode asks", async () => {
  const local = memoryArea();
  await local.set({ browserPermissionMode: "other" });
  assert.equal(await readPermissionMode(local), "ask");
});

test("upgrade drops the credential of a browser that was switched off", async () => {
  const credential = { id: "d", userId: "u", token: "t" };

  // Switched off before the upgrade: the credential is dropped.
  const off = memoryArea();
  await off.set({ browserEnabled: false });
  await saveCredential(off, credential);
  await off.set({ browserStoppedThreads: ["t1"] });
  await migrateControlState(off);
  assert.equal(await readCredential(off), null);
  assert.equal((await off.get("browserEnabled")).browserEnabled, undefined);
  assert.equal(
    (await off.get("browserStoppedThreads")).browserStoppedThreads,
    undefined,
  );

  // On, or never set: the credential stays; both retired keys still go.
  for (const enabled of [true, undefined]) {
    const area = memoryArea();
    if (enabled !== undefined) await area.set({ browserEnabled: enabled });
    await saveCredential(area, credential);
    await area.set({ browserStoppedThreads: ["t1"] });
    await migrateControlState(area);
    assert.deepEqual(await readCredential(area), credential);
    assert.equal((await area.get("browserEnabled")).browserEnabled, undefined);
    assert.equal(
      (await area.get("browserStoppedThreads")).browserStoppedThreads,
      undefined,
    );
  }
});
