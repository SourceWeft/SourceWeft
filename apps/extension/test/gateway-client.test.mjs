import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

const { connectGateway, keepGateway } = await load("../lib/gateway-client.ts");
const { pair, browserName } = await load("../lib/pairing.ts");
const {
  clearCredential,
  createStartedCalls,
  loadControlState,
  readCredential,
  saveControlledTabs,
  saveCredential,
  saveStoppedThreads,
  setEnabled,
} = await load("../lib/control-state.ts");
const { manifestAccess } = await load("../lib/manifest.ts");

/** Lets pending promise chains run; the fake clock never moves on its own. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeClock() {
  let now = 1_000_000;
  let nextId = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(run, ms) {
      timers.set(++nextId, { at: now + ms, run });
      return nextId;
    },
    clearTimeout: (id) => void timers.delete(id),
    async advance(ms) {
      const end = now + ms;
      await settle();
      for (;;) {
        const due = [...timers]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
        await settle();
      }
      now = end;
    },
  };
}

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

function setup({
  enabled = true,
  token = "device-token",
  onCall = async () => ({ ok: true, result: { tabs: [] } }),
  onConnected,
  random = () => 0.5,
} = {}) {
  const clock = fakeClock();
  const sockets = [];
  const cleared = [];
  const statuses = [];
  const ended = [];
  const started = new Set();
  const state = { enabled, token };
  const deps = {
    url: "wss://api.example/v1/browser-devices/socket",
    isEnabled: async () => state.enabled,
    readCredential: async () => (state.token ? { token: state.token } : null),
    clearCredential: async (value) => {
      cleared.push(value);
      state.token = null;
    },
    markStarted: async (id) => !started.has(id) && !!started.add(id),
    createSocket(url) {
      const socket = {
        url,
        sent: [],
        closed: false,
        send: (data) =>
          socket.sent.push({ at: clock.now(), ...JSON.parse(data) }),
        close: () => void (socket.closed = true),
        open: () => socket.onopen?.(),
        receive: (frame) => socket.onmessage?.({ data: JSON.stringify(frame) }),
        drop: (code) => socket.onclose?.({ code }),
      };
      sockets.push(socket);
      return socket;
    },
    onStatus: (status) => statuses.push(status),
    onConnected,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random,
  };
  const calls = [];
  const connect = () =>
    connectGateway(
      deps,
      (call, signal) => {
        calls.push({ call, signal });
        return onCall(call, signal);
      },
      (threadId) => ended.push(threadId),
    );
  const open = async () => {
    const gateway = connect();
    await settle();
    sockets[0].open();
    sockets[0].receive({ type: "connected", deviceId: "d", userId: "u" });
    return gateway;
  };
  const call = (id = "run:tool", extra = {}) => ({
    type: "call",
    id,
    threadId: "thread-1",
    action: "tabs",
    args: {},
    deadline: clock.now() + 180_000,
    ...extra,
  });
  return {
    clock,
    sockets,
    cleared,
    statuses,
    ended,
    calls,
    state,
    started,
    deps,
    connect,
    open,
    call,
  };
}

const frames = (socket, type) =>
  socket.sent
    .filter((frame) => frame.type === type)
    .map(({ at, ...frame }) => frame);

test("the first frame is hello, and the token is not in the address", async () => {
  const t = setup();
  t.connect();
  await settle();
  assert.equal(t.sockets[0].url, t.deps.url);
  assert.deepEqual(t.sockets[0].sent, []);
  t.sockets[0].open();
  assert.deepEqual(t.sockets[0].sent, [
    { at: t.clock.now(), type: "hello", token: "device-token" },
  ]);
});

test("a heartbeat goes out well within every 20 seconds", async () => {
  const t = setup();
  await t.open();
  const socket = t.sockets[0];
  const from = t.clock.now();
  for (let second = 0; second < 60; second += 5) {
    await t.clock.advance(5_000);
    socket.receive({ type: "heartbeat" });
  }
  const times = socket.sent
    .filter((frame) => frame.type === "heartbeat")
    .map((frame) => frame.at);
  assert.equal(times.length, 12);
  let last = from;
  for (const at of times) {
    assert.ok(at - last <= 5_000);
    last = at;
  }
  assert.equal(t.sockets.length, 1);
});

test("a repeated call id runs once and gets the same reply", async () => {
  let finish;
  const t = setup({
    onCall: () => new Promise((resolve) => (finish = resolve)),
  });
  await t.open();
  const socket = t.sockets[0];
  const frame = t.call();
  socket.receive(frame);
  socket.receive(frame);
  await settle();
  finish({ ok: true, result: { moved: true } });
  await settle();
  socket.receive(frame);
  await settle();
  assert.equal(t.calls.length, 1);
  assert.equal(frames(socket, "accepted").length, 3);
  const reply = {
    type: "result",
    id: "run:tool",
    ok: true,
    result: { moved: true },
  };
  assert.deepEqual(frames(socket, "result"), [reply, reply, reply]);
  assert.deepEqual(socket.sent.map((sent) => sent.type).slice(0, 2), [
    "hello",
    "accepted",
  ]);
});

test("a call started before, whose reply is gone, is not run again", async () => {
  const t = setup();
  t.started.add("run:tool");
  await t.open();
  t.sockets[0].receive(t.call());
  await settle();
  assert.equal(t.calls.length, 0);
  assert.deepEqual(frames(t.sockets[0], "result"), [
    { type: "result", id: "run:tool", ok: false, errorCode: "OUTCOME_UNKNOWN" },
  ]);
});

test("run_end is passed on and drops that thread's cached replies", async () => {
  const t = setup();
  await t.open();
  const socket = t.sockets[0];
  socket.receive(t.call());
  await settle();
  socket.receive({ type: "run_end", threadId: "thread-1" });
  socket.receive(t.call());
  await settle();
  assert.deepEqual(t.ended, ["thread-1"]);
  assert.equal(t.calls.length, 1);
  assert.equal(frames(socket, "result")[1].errorCode, "OUTCOME_UNKNOWN");
});

test("no call is handled before the on-connect once-grant drop finishes", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const t = setup({ onConnected: () => gate });
  await t.open();
  // A call arrives right after connect; it must wait for the drop.
  t.sockets[0].receive(t.call());
  await settle();
  assert.equal(t.calls.length, 0);
  // The accepted frame still goes out immediately.
  assert.equal(frames(t.sockets[0], "accepted").length, 1);
  release();
  await settle();
  assert.equal(t.calls.length, 1);
});

test("the revoked close code clears the credential and ends reconnecting", async () => {
  const t = setup();
  await t.open();
  t.sockets[0].drop(4001);
  await t.clock.advance(600_000);
  assert.deepEqual(t.cleared, ["device-token"]);
  assert.equal(t.sockets.length, 1);
  assert.equal(t.statuses.at(-1), "revoked");
});

test("nothing connects while browser control is not on", async () => {
  for (const off of [{ enabled: false }, { token: null }]) {
    const t = setup(off);
    t.connect();
    await t.clock.advance(600_000);
    assert.equal(t.sockets.length, 0);
  }
});

test("turning it off is respected by the next reconnect", async () => {
  const t = setup();
  await t.open();
  t.state.enabled = false;
  t.sockets[0].drop(1006);
  await t.clock.advance(600_000);
  assert.equal(t.sockets.length, 1);
});

test("other closes reconnect with capped, jittered, growing delays", async () => {
  for (const [random, expected] of [
    [() => 0, [500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]],
    [() => 1, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]],
  ]) {
    const t = setup({ random });
    t.connect();
    await settle();
    for (const [index, delay] of expected.entries()) {
      // Opening is not enough to start over; only `connected` is.
      t.sockets[index].open();
      t.sockets[index].drop([1006, 1008, 1011][index % 3]);
      await t.clock.advance(delay - 1);
      assert.equal(t.sockets.length, index + 1, `early at ${index}`);
      await t.clock.advance(1);
      assert.equal(t.sockets.length, index + 2, `late at ${index}`);
    }
    const last = t.sockets.at(-1);
    last.open();
    last.receive({ type: "connected", deviceId: "d", userId: "u" });
    last.drop(1006);
    await t.clock.advance(expected[0]);
    assert.equal(t.sockets.length, expected.length + 2);
    assert.deepEqual(t.cleared, []);
  }
});

test("a silent server is given up on and reconnected", async () => {
  const t = setup();
  t.connect();
  await settle();
  await t.clock.advance(20_000);
  assert.equal(t.sockets[0].closed, true);
  await t.clock.advance(1_000);
  assert.equal(t.sockets.length, 2);
});

const hang = () => new Promise(() => {});

test("cancel aborts the running call's signal", async () => {
  const t = setup({ onCall: hang });
  await t.open();
  t.sockets[0].receive(t.call("a"));
  t.sockets[0].receive(t.call("b"));
  await settle();
  t.sockets[0].receive({ type: "cancel", id: "a" });
  await settle();
  assert.equal(t.calls[0].signal.aborted, true);
  assert.equal(t.calls[1].signal.aborted, false);
  assert.deepEqual(frames(t.sockets[0], "result"), [
    { type: "result", id: "a", ok: false, errorCode: "CANCELLED" },
  ]);
});

test("a call is aborted 180 seconds after it was received", async () => {
  const t = setup({ onCall: hang });
  await t.open();
  const socket = t.sockets[0];
  socket.receive(t.call("a"));
  await settle();
  for (let second = 0; second < 175; second += 5) {
    await t.clock.advance(5_000);
    socket.receive({ type: "heartbeat" });
  }
  assert.equal(t.calls[0].signal.aborted, false);
  await t.clock.advance(5_000);
  assert.equal(t.calls[0].signal.reason, "TIMEOUT");
  assert.equal(frames(socket, "result")[0].errorCode, "TIMEOUT");
});

test("a browser clock far ahead of the server does not time a call out", async () => {
  const t = setup();
  await t.open();
  // To this browser the server's deadline passed an hour ago.
  t.sockets[0].receive(t.call("a", { deadline: t.clock.now() - 3_600_000 }));
  await settle();
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].signal.aborted, false);
  assert.equal(frames(t.sockets[0], "result")[0].ok, true);
});

test("a lost socket aborts its calls and sends nothing more on it", async () => {
  const t = setup({ onCall: hang });
  await t.open();
  t.sockets[0].receive(t.call());
  await settle();
  t.sockets[0].drop(1006);
  await settle();
  assert.equal(t.calls[0].signal.aborted, true);
  assert.deepEqual(frames(t.sockets[0], "result"), []);
});

test("close() aborts calls, closes the socket and never reconnects", async () => {
  const t = setup({ onCall: hang });
  const gateway = await t.open();
  t.sockets[0].receive(t.call());
  await settle();
  gateway.close();
  t.sockets[0].drop(1006);
  await t.clock.advance(600_000);
  assert.equal(t.calls[0].signal.aborted, true);
  assert.equal(t.sockets[0].closed, true);
  assert.equal(t.sockets.length, 1);
});

test("close() before the credential is read opens no socket", async () => {
  const t = setup();
  t.connect().close();
  await t.clock.advance(600_000);
  assert.equal(t.sockets.length, 0);
});

test("a reply too large for one frame is replaced by an error", async () => {
  const t = setup({
    onCall: async () => ({
      ok: true,
      result: { data: "x".repeat(8 * 1024 * 1024) },
    }),
  });
  await t.open();
  t.sockets[0].receive(t.call());
  await settle();
  assert.deepEqual(frames(t.sockets[0], "result"), [
    {
      type: "result",
      id: "run:tool",
      ok: false,
      errorCode: "RESULT_UNAVAILABLE",
    },
  ]);
});

test("one gateway is kept while wanted and replaced with the credential", async () => {
  let wanted = null;
  const log = [];
  const awake = [];
  const sync = keepGateway({
    wanted: async () => wanted,
    open: () => {
      const key = wanted;
      log.push(`open ${key}`);
      return { close: () => log.push(`close ${key}`) };
    },
    keepAwake: async (on) => void awake.push(on),
  });
  await sync();
  wanted = "one";
  await Promise.all([sync(), sync(), sync()]);
  wanted = "two";
  await sync();
  wanted = null;
  await sync();
  assert.deepEqual(log, ["open one", "close one", "open two", "close two"]);
  assert.deepEqual(awake, [false, true, true, true, true, false]);
});

const redirectUrl =
  "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/browser-pair";

function pairSetup(answer) {
  const seen = { opened: [], claims: [], saved: [] };
  const deps = {
    webOrigin: "https://web.example",
    apiOrigin: "https://api.example",
    redirectUrl,
    browserName: "Google Chrome (macOS)",
    async launchWebAuthFlow(url) {
      seen.opened.push(new URL(url));
      return answer(new URL(url).searchParams.get("state"));
    },
    async fetch(url, init) {
      seen.claims.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ id: "device-1", userId: "user-1", token: "secret" }),
        { status: 200 },
      );
    },
    saveCredential: async (credential) => void seen.saved.push(credential),
  };
  return { seen, deps };
}

test("pairing proves the verifier and stores the credential", async () => {
  const { seen, deps } = pairSetup(
    (state) => `${redirectUrl}?code=one-code&state=${state}`,
  );
  assert.deepEqual(await pair(deps), { id: "device-1", userId: "user-1" });
  const [page] = seen.opened;
  assert.equal(page.origin + page.pathname, "https://web.example/browser-pair");
  assert.equal(page.searchParams.get("name"), "Google Chrome (macOS)");
  const [claim] = seen.claims;
  assert.equal(claim.url, "https://api.example/v1/browser-devices/claim");
  assert.equal(claim.init.method, "POST");
  assert.equal(claim.init.credentials, "omit");
  const body = JSON.parse(claim.init.body);
  assert.equal(body.code, "one-code");
  assert.match(body.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    page.searchParams.get("challenge"),
    createHash("sha256").update(body.verifier).digest("hex"),
  );
  assert.deepEqual(seen.saved, [
    { id: "device-1", userId: "user-1", token: "secret" },
  ]);
});

test("a result with another state is discarded before any claim", async () => {
  for (const answer of [
    () => `${redirectUrl}?code=one-code&state=other`,
    () => `${redirectUrl}?code=one-code`,
    (state) => `https://evil.example/browser-pair?code=c&state=${state}`,
    (state) => `${redirectUrl}?state=${state}`,
    () => undefined,
  ]) {
    const { seen, deps } = pairSetup(answer);
    await assert.rejects(pair(deps));
    assert.deepEqual(seen.claims, []);
    assert.deepEqual(seen.saved, []);
  }
});

test("a refused claim stores nothing and its error names no secret", async () => {
  const { seen, deps } = pairSetup(
    (state) => `${redirectUrl}?code=one-code&state=${state}`,
  );
  deps.fetch = async () => new Response("{}", { status: 401 });
  await assert.rejects(pair(deps), (error) => {
    assert.doesNotMatch(String(error.stack), /one-code/);
    return true;
  });
  assert.deepEqual(seen.saved, []);
});

test("the browser is named by its brand and system", () => {
  assert.equal(
    browserName({
      brands: [
        { brand: "Not)A;Brand" },
        { brand: "Chromium" },
        { brand: "Google Chrome" },
      ],
      platform: "macOS",
    }),
    "Google Chrome (macOS)",
  );
  assert.equal(browserName(undefined), "Chrome");
});

test("what is on and stopped survives the worker; tabs last the session", async () => {
  const areas = { local: memoryArea(), session: memoryArea() };
  assert.deepEqual(await loadControlState(areas), {
    enabled: false,
    stoppedThreads: new Set(),
    controlledTabs: [],
  });
  await setEnabled(areas.local, true);
  await saveStoppedThreads(areas.local, new Set(["thread-1"]));
  const tabs = [{ tabId: 7, threadId: null, kind: "handed_over" }];
  await saveControlledTabs(areas.session, tabs);
  assert.deepEqual(await loadControlState(areas), {
    enabled: true,
    stoppedThreads: new Set(["thread-1"]),
    controlledTabs: tabs,
  });
  assert.deepEqual(
    (await loadControlState({ ...areas, session: memoryArea() }))
      .controlledTabs,
    [],
  );
});

test("clearing a dead credential leaves a newer one alone", async () => {
  const area = memoryArea();
  const credential = { id: "d", userId: "u", token: "new" };
  await saveCredential(area, credential);
  await clearCredential(area, "old");
  assert.deepEqual(await readCredential(area), credential);
  await clearCredential(area, "new");
  assert.equal(await readCredential(area), null);
});

test("a call id is recorded once, also when claimed at the same time", async () => {
  const session = memoryArea();
  const mark = createStartedCalls(session);
  assert.deepEqual(await Promise.all([mark("a"), mark("b"), mark("a")]), [
    true,
    true,
    false,
  ]);
  assert.equal(await createStartedCalls(session)("b"), false);
});

test("only the Chrome build may control the browser", () => {
  const chrome = manifestAccess("chrome");
  assert.equal(chrome.minimum_chrome_version, "125");
  assert.deepEqual(chrome.permissions, [
    "contextMenus",
    "activeTab",
    "scripting",
    "storage",
    "debugger",
    "identity",
    "tabGroups",
    "alarms",
  ]);
  // Its page is reached as the options page, not from a button in the panel.
  assert.deepEqual(chrome.options_ui, {
    page: "browser-control.html",
    open_in_tab: true,
  });
  const edge = manifestAccess("edge");
  assert.equal(edge.minimum_chrome_version, "116");
  assert.equal("options_ui" in edge, false);
  assert.deepEqual(edge.permissions, [
    "contextMenus",
    "activeTab",
    "scripting",
    "storage",
  ]);
  // Chrome grants all sites at install; elsewhere it is asked for when needed.
  assert.deepEqual(chrome.host_permissions, ["<all_urls>"]);
  assert.equal("optional_host_permissions" in chrome, false);
  assert.deepEqual(edge.optional_host_permissions, ["<all_urls>"]);
  assert.equal("host_permissions" in edge, false);
});

test("every locale has the same strings", () => {
  const keys = (locale) =>
    Object.keys(
      JSON.parse(
        readFileSync(
          new URL(
            `../public/_locales/${locale}/messages.json`,
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    ).sort();
  assert.deepEqual(keys("zh_CN"), keys("en"));
  assert.deepEqual(keys("zh_TW"), keys("en"));
});
