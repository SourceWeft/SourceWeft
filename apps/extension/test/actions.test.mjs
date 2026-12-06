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

const { runAction, runEndCleanup, stopThreads, resumeThread } =
  await load("../lib/actions.ts");

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A faithful-enough set of injected capabilities; every call is logged for
 * assertions, and any part can be overridden one level deep. */
function fakeDeps(patch = {}) {
  const calls = [];
  const log =
    (name) =>
    (...args) => {
      calls.push([name, ...args]);
    };
  const refStore = new Map();
  const base = {
    isStopped: async () => false,
    site: {
      check: async () => ({ ok: true }),
      store: async () => ({
        ownOrigins: [],
        blockedHosts: [],
        allowedOrigins: [],
      }),
      decide: () => "allow",
    },
    tabs: {
      resolve: async () => ({ ok: true }),
      list: async () => [],
      open: async (_threadId, url) => {
        log("open")(url);
        return 777;
      },
      handOff: async (tabId) => log("handOff")(tabId),
      loaded: async (tabId) => log("loaded")(tabId),
      info: async (tabId) => ({
        tabId,
        url: "https://site.example/",
        title: "Site",
      }),
    },
    session: {
      attach: async (tabId) => log("attach")(tabId),
      detach: async (tabId) => log("detach")(tabId),
      readTargets: async () => [{ url: "https://site.example/" }],
      read: async () => ({ text: "page body", page: 1, pages: 1, refs: [] }),
      sensitive: async () => false,
      navigate: async (tabId, url) => log("navigate")(tabId, url),
      historyEntry: async () => ({ id: 11, url: "https://site.example/prev" }),
      historyGo: async (tabId, entryId) => log("historyGo")(tabId, entryId),
      scrollPage: async () => true,
      verifyRef: async () => true,
      scrollToRef: async () => true,
      screenshot: async () => "PNGDATA",
    },
    refs: {
      remember: (tabId, data) => {
        log("remember")(tabId, data);
        refStore.set(tabId, data);
      },
      recall: (tabId) => refStore.get(tabId),
    },
    wait: async (ms) => log("wait")(ms),
    stop: {
      record: async (t) => log("record")(t),
      unrecord: async (t) => log("unrecord")(t),
      abort: (t) => log("abort")(t),
      detachThreadTabs: async (t) => log("detachThreadTabs")(t),
    },
    cleanup: {
      list: async () => [],
      detach: async (tabId) => log("cleanup.detach")(tabId),
      removeMarker: async (tabId) => log("removeMarker")(tabId),
      closeTab: async (tabId) => log("closeTab")(tabId),
    },
  };
  const deps = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    deps[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? { ...base[key], ...value }
        : value;
  }
  return { deps, calls, refStore };
}

const run = (action, args, deps, signal = new AbortController().signal) =>
  runAction({ threadId: "t1", action, args }, signal, deps);

test("a stopped thread gets STOPPED_BY_USER for every action", async () => {
  const { deps, calls } = fakeDeps({ isStopped: async () => true });
  for (const [action, args] of [
    ["tabs", {}],
    ["read", { tabId: 5, page: 1 }],
    ["navigate", { url: "https://site.example/" }],
    ["screenshot", { tabId: 5 }],
    ["scroll", { tabId: 5, direction: "down" }],
  ]) {
    assert.deepEqual(await run(action, args, deps), {
      ok: false,
      errorCode: "STOPPED_BY_USER",
    });
  }
  // Nothing was attached, opened or navigated.
  assert.deepEqual(calls, []);
});

test("a tab outside the agent group is NOT_ALLOWED", async () => {
  const { deps, calls } = fakeDeps({
    tabs: { resolve: async () => ({ ok: false }) },
  });
  for (const [action, args] of [
    ["read", { tabId: 9, page: 1 }],
    ["scroll", { tabId: 9, direction: "down" }],
    ["screenshot", { tabId: 9 }],
    ["navigate", { tabId: 9, url: "https://site.example/" }],
    ["handoff", { tabId: 9, reason: "sign in" }],
    ["wait", { tabId: 9 }],
  ]) {
    assert.deepEqual(await run(action, args, deps), {
      ok: false,
      errorCode: "NOT_ALLOWED",
    });
  }
  assert.ok(!calls.some(([name]) => name === "navigate"));
});

test("read returns the page and stores its refs", async () => {
  const refs = [
    { ref: "e1", target: { backendNodeId: 7, role: "button", name: "Go" } },
  ];
  const { deps, refStore } = fakeDeps({
    session: {
      read: async () => ({ text: "hello", page: 1, pages: 2, refs }),
    },
    tabs: {
      info: async (tabId) => ({
        tabId,
        url: "https://site.example/a",
        title: "A",
      }),
    },
  });
  const result = await run("read", { tabId: 5, page: 1 }, deps);
  assert.deepEqual(result, {
    ok: true,
    result: {
      url: "https://site.example/a",
      title: "A",
      text: "hello",
      page: 1,
      pages: 2,
    },
  });
  assert.equal(refStore.get(5).url, "https://site.example/a");
  assert.equal(refStore.get(5).map.get("e1").backendNodeId, 7);
});

test("read discards content when the page redirected to an unauthorized site", async () => {
  let calledFor = [];
  const { deps, calls } = fakeDeps({
    site: {
      check: async ({ url }) => {
        calledFor.push(url);
        // The first (before) check passes; the second (after) fails.
        return calledFor.length === 1
          ? { ok: true }
          : { ok: false, errorCode: "NOT_ALLOWED" };
      },
    },
    tabs: {
      info: async (tabId) =>
        calledFor.length === 0
          ? { tabId, url: "https://site.example/", title: "S" }
          : { tabId, url: "https://evil.example/", title: "E" },
    },
  });
  const result = await run("read", { tabId: 5, page: 1 }, deps);
  assert.deepEqual(result, { ok: false, errorCode: "NOT_ALLOWED" });
  assert.ok(!calls.some(([name]) => name === "remember"));
});

test("read reports STALE_REF when the page navigated while it was read", async () => {
  let reads = 0;
  const { deps } = fakeDeps({
    tabs: {
      info: async (tabId) => {
        reads += 1;
        return reads <= 1
          ? { tabId, url: "https://site.example/one", title: "1" }
          : { tabId, url: "https://site.example/two", title: "2" };
      },
    },
  });
  assert.deepEqual(await run("read", { tabId: 5, page: 1 }, deps), {
    ok: false,
    errorCode: "STALE_REF",
  });
});

test("read skips blocked and own subframes but keeps ordinary ones", async () => {
  const seen = [];
  const { deps } = fakeDeps({
    site: {
      decide: (url) =>
        url.includes("bank")
          ? "blocked"
          : url.includes("self")
            ? "restricted"
            : "allow",
    },
    session: {
      readTargets: async () => [
        { url: "https://site.example/" },
        { sessionId: "a", url: "https://bank.example/" },
        { sessionId: "b", url: "https://self.example/" },
        { sessionId: "c", url: "https://widget.example/" },
      ],
      read: async ({ frames }) => {
        for (const frame of frames) seen.push(frame.url);
        return { text: "x", page: 1, pages: 1, refs: [] };
      },
    },
  });
  await run("read", { tabId: 5, page: 1 }, deps);
  assert.deepEqual(seen, ["https://site.example/", "https://widget.example/"]);
});

test("scroll by a missing or mismatched ref is STALE_REF", async () => {
  const { deps } = fakeDeps();
  // No stored read at all.
  assert.deepEqual(
    await run("scroll", { tabId: 5, ref: "e1", direction: "down" }, deps),
    {
      ok: false,
      errorCode: "STALE_REF",
    },
  );
  // A stored read whose element has since been replaced.
  const stored = fakeDeps({
    session: {
      verifyRef: async () => false, // element replaced
    },
  });
  stored.refStore.set(5, {
    url: "https://site.example/",
    map: new Map([["e1", { backendNodeId: 1, role: "button", name: "x" }]]),
  });
  assert.deepEqual(
    await run(
      "scroll",
      { tabId: 5, ref: "e1", direction: "down" },
      stored.deps,
    ),
    { ok: false, errorCode: "STALE_REF" },
  );
});

test("scroll by a live ref moves and reports it", async () => {
  const t = fakeDeps({ session: { scrollToRef: async () => true } });
  t.refStore.set(5, {
    url: "https://site.example/",
    map: new Map([["e1", { backendNodeId: 1, role: "button", name: "x" }]]),
  });
  assert.deepEqual(
    await run("scroll", { tabId: 5, ref: "e1", direction: "down" }, t.deps),
    {
      ok: true,
      result: { moved: true },
    },
  );
});

test("a page scroll reports whether it moved", async () => {
  const { deps } = fakeDeps({ session: { scrollPage: async () => false } });
  assert.deepEqual(await run("scroll", { tabId: 5, direction: "down" }, deps), {
    ok: true,
    result: { moved: false },
  });
});

test("screenshot hands off when a filled card field is present", async () => {
  const { deps } = fakeDeps({ session: { sensitive: async () => true } });
  assert.deepEqual(await run("screenshot", { tabId: 5 }, deps), {
    ok: false,
    errorCode: "HANDOFF_REQUIRED",
  });
});

test("screenshot is blocked when a subframe is on the blocked list", async () => {
  const { deps } = fakeDeps({
    site: { decide: (url) => (url.includes("bank") ? "blocked" : "allow") },
    session: {
      readTargets: async () => [
        { url: "https://site.example/" },
        { sessionId: "a", url: "https://bank.example/" },
      ],
    },
  });
  assert.deepEqual(await run("screenshot", { tabId: 5 }, deps), {
    ok: false,
    errorCode: "SITE_BLOCKED",
  });
});

test("screenshot returns PNG data when clean", async () => {
  const { deps } = fakeDeps();
  assert.deepEqual(await run("screenshot", { tabId: 5 }, deps), {
    ok: true,
    result: { mimeType: "image/png", data: "PNGDATA" },
  });
});

test("screenshot that cannot meet the size limit is unavailable, not another format", async () => {
  const { deps } = fakeDeps({ session: { screenshot: async () => null } });
  assert.deepEqual(await run("screenshot", { tabId: 5 }, deps), {
    ok: false,
    errorCode: "RESULT_UNAVAILABLE",
  });
});

test("navigate opens a background tab for a url and checks the landing page", async () => {
  const { deps, calls } = fakeDeps({
    tabs: {
      info: async (tabId) => ({
        tabId,
        url: "https://site.example/home",
        title: "Home",
      }),
    },
  });
  const result = await run("navigate", { url: "https://site.example/" }, deps);
  assert.deepEqual(result, {
    ok: true,
    result: { tabId: 777, url: "https://site.example/home", title: "Home" },
  });
  assert.ok(
    calls.some(
      ([name, url]) => name === "open" && url === "https://site.example/",
    ),
  );
});

test("navigate waits for the new tab to load before judging its address", async () => {
  // A freshly opened tab reports no address until it starts loading; reading
  // it too early must not be mistaken for a restricted page.
  let loaded = false;
  const { deps } = fakeDeps({
    tabs: {
      loaded: async () => {
        loaded = true;
      },
      info: async (tabId) => ({
        tabId,
        url: loaded ? "https://site.example/home" : "",
        title: loaded ? "Home" : "",
      }),
    },
    site: {
      check: async ({ url }) =>
        url === "" ? { ok: false, errorCode: "RESTRICTED_PAGE" } : { ok: true },
    },
  });
  assert.deepEqual(
    await run("navigate", { url: "https://site.example/" }, deps),
    {
      ok: true,
      result: { tabId: 777, url: "https://site.example/home", title: "Home" },
    },
  );
});

test("navigate rejects a non-http destination before touching any tab", async () => {
  const { deps, calls } = fakeDeps();
  assert.deepEqual(
    await run("navigate", { url: "javascript:alert(1)" }, deps),
    {
      ok: false,
      errorCode: "RESTRICTED_PAGE",
    },
  );
  assert.deepEqual(calls, []);
});

test("back goes to the very history entry whose url was checked", async () => {
  const checked = [];
  const { deps, calls } = fakeDeps({
    site: {
      check: async ({ url }) => {
        checked.push(url);
        return { ok: true };
      },
    },
    session: {
      historyEntry: async () => ({ id: 42, url: "https://site.example/prev" }),
    },
    tabs: {
      info: async (tabId) => ({
        tabId,
        url: "https://site.example/prev",
        title: "P",
      }),
    },
  });
  const result = await run("navigate", { tabId: 5, direction: "back" }, deps);
  assert.ok(result.ok);
  // The entry's url was authorized before navigating.
  assert.ok(checked.includes("https://site.example/prev"));
  // And the navigation went to that exact entry id, not a re-derived one.
  assert.ok(
    calls.some(([name, , entryId]) => name === "historyGo" && entryId === 42),
  );
});

test("back to an unauthorized history entry does not navigate and detaches", async () => {
  const { deps, calls } = fakeDeps({
    site: {
      check: async ({ url }) =>
        url.includes("prev")
          ? { ok: false, errorCode: "SITE_BLOCKED" }
          : { ok: true },
    },
    session: {
      historyEntry: async () => ({ id: 7, url: "https://prev.example/" }),
    },
  });
  assert.deepEqual(
    await run("navigate", { tabId: 5, direction: "back" }, deps),
    {
      ok: false,
      errorCode: "SITE_BLOCKED",
    },
  );
  assert.ok(!calls.some(([name]) => name === "historyGo"));
  // Reading the history needed the debugger; a failed check must not leave it on.
  assert.ok(calls.some(([name, tabId]) => name === "detach" && tabId === 5));
});

test("a read whose first site check fails never attaches the debugger", async () => {
  const { deps, calls } = fakeDeps({
    site: { check: async () => ({ ok: false, errorCode: "NOT_ALLOWED" }) },
  });
  assert.deepEqual(await run("read", { tabId: 5, page: 1 }, deps), {
    ok: false,
    errorCode: "NOT_ALLOWED",
  });
  assert.ok(!calls.some(([name]) => name === "attach"));
});

test("a screenshot whose first site check fails never attaches the debugger", async () => {
  const { deps, calls } = fakeDeps({
    site: { check: async () => ({ ok: false, errorCode: "SITE_BLOCKED" }) },
  });
  assert.deepEqual(await run("screenshot", { tabId: 5 }, deps), {
    ok: false,
    errorCode: "SITE_BLOCKED",
  });
  assert.ok(!calls.some(([name]) => name === "attach"));
});

test("tabs lists allowed tabs in full and others as origin only", async () => {
  const { deps } = fakeDeps({
    tabs: {
      list: async () => [
        { tabId: 1, url: "https://ok.example/page?x=1", title: "OK" },
        {
          tabId: 2,
          url: "https://secret.example/path?token=abc",
          title: "Secret",
        },
      ],
    },
    site: {
      decide: (url) => (url.includes("ok.example") ? "allow" : "ask"),
    },
  });
  assert.deepEqual(await run("tabs", {}, deps), {
    ok: true,
    result: {
      tabs: [
        { tabId: 1, url: "https://ok.example/page?x=1", title: "OK" },
        { tabId: 2, url: "https://secret.example", title: "" },
      ],
    },
  });
});

test("handoff brings the tab forward, detaches, and asks no permission", async () => {
  const checked = [];
  const { deps, calls } = fakeDeps({
    site: {
      check: async ({ url }) => {
        checked.push(url);
        return { ok: true };
      },
    },
  });
  assert.deepEqual(
    await run("handoff", { tabId: 5, reason: "please sign in" }, deps),
    {
      ok: true,
      result: { tabId: 5 },
    },
  );
  assert.deepEqual(checked, []); // no site check at all
  assert.ok(calls.some(([name, tabId]) => name === "handOff" && tabId === 5));
  assert.ok(calls.some(([name, tabId]) => name === "detach" && tabId === 5));
});

test("wait honours the signal and returns the page url and title", async () => {
  const { deps, calls } = fakeDeps({
    tabs: {
      info: async (tabId) => ({
        tabId,
        url: "https://site.example/x",
        title: "X",
      }),
    },
  });
  assert.deepEqual(await run("wait", { tabId: 5, ms: 200 }, deps), {
    ok: true,
    result: { url: "https://site.example/x", title: "X" },
  });
  assert.ok(calls.some(([name, ms]) => name === "wait" && ms === 200));
});

test("an abort during an action ends it with the abort's code and sends no more", async () => {
  let release;
  const { deps, calls } = fakeDeps({
    session: {
      read: () =>
        new Promise((resolve) => {
          release = () => resolve({ text: "x", page: 1, pages: 1, refs: [] });
        }),
    },
  });
  const controller = new AbortController();
  const result = run("read", { tabId: 5, page: 1 }, deps, controller.signal);
  await settle();
  controller.abort("STOPPED_BY_USER");
  release();
  assert.deepEqual(await result, { ok: false, errorCode: "STOPPED_BY_USER" });
  // The post-read site check and the ref store were skipped after the abort.
  assert.ok(!calls.some(([name]) => name === "remember"));
});

test("an aborted scroll sends no page-changing command", async () => {
  const controller = new AbortController();
  controller.abort("CANCELLED");
  const { deps, calls } = fakeDeps();
  assert.deepEqual(
    await run(
      "scroll",
      { tabId: 5, direction: "down" },
      deps,
      controller.signal,
    ),
    { ok: false, errorCode: "CANCELLED" },
  );
  assert.ok(!calls.some(([name]) => name === "attach"));
});

test("stopThreads records, aborts and detaches each thread", async () => {
  const { deps, calls } = fakeDeps();
  await stopThreads(["t1", "t2"], deps);
  for (const t of ["t1", "t2"]) {
    assert.ok(calls.some(([name, id]) => name === "record" && id === t));
    assert.ok(calls.some(([name, id]) => name === "abort" && id === t));
    assert.ok(
      calls.some(([name, id]) => name === "detachThreadTabs" && id === t),
    );
  }
});

test("resumeThread clears only the stop", async () => {
  const { deps, calls } = fakeDeps();
  await resumeThread("t1", deps);
  assert.deepEqual(calls, [["unrecord", "t1"]]);
});

test("run_end closes intermediate tabs, keeps the last and handed-off, detaches all", async () => {
  const { deps, calls } = fakeDeps({
    cleanup: {
      list: async () => [
        { tabId: 1, kind: "agent", usedAt: 10 },
        { tabId: 2, kind: "agent", usedAt: 30 },
        { tabId: 3, kind: "agent", usedAt: 20 },
        { tabId: 4, kind: "handoff", usedAt: 5 },
      ],
    },
  });
  await runEndCleanup("t1", deps);
  const closed = calls
    .filter(([name]) => name === "closeTab")
    .map(([, id]) => id)
    .sort();
  const detached = calls
    .filter(([name]) => name === "cleanup.detach")
    .map(([, id]) => id)
    .sort();
  // Tab 2 is the most recently used agent tab and is kept; 4 is handed off.
  assert.deepEqual(closed, [1, 3]);
  // Every tab of the thread is detached.
  assert.deepEqual(detached, [1, 2, 3, 4]);
});
