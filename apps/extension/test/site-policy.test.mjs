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
  PROMPT_ANSWER_MESSAGE,
  PROMPT_VIEW_MESSAGE,
  blockedHostFrom,
  checkSiteAccess,
  createSitePrompts,
  handlePromptMessage,
  requestSiteAccess,
  siteDecision,
} = await load("../lib/site-policy.ts");
const { BLOCKED_SITES } = await load("../lib/blocked-sites.ts");
const {
  allowSite,
  allowSiteOnce,
  blockSite,
  dropAllOnceSites,
  dropOnceSites,
  readOnceSites,
  readSiteLists,
  removeAllowedSite,
  unblockSite,
} = await load("../lib/control-state.ts");
const { targets } = await load("../lib/targets.ts");

const settle = () => new Promise((resolve) => setImmediate(resolve));

const { webOrigin, apiOrigin } = targets({
  VITE_WEB_BASE_URL: "https://app.example.net",
  VITE_API_BASE_URL: "https://api.example.net",
});
const ownOrigins = [webOrigin, apiOrigin];

const store = (extra = {}) => ({
  ownOrigins,
  blockedHosts: [],
  allowedOrigins: [],
  ...extra,
});

function memoryArea() {
  const items = new Map();
  return {
    items,
    async get(key) {
      await settle();
      return items.has(key) ? { [key]: structuredClone(items.get(key)) } : {};
    },
    async set(values) {
      await settle();
      for (const [key, value] of Object.entries(values))
        items.set(key, structuredClone(value));
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

function setup({
  builtInBlocked = ["bank.example"],
  openWindow,
  mode = "ask",
} = {}) {
  let now = 0;
  let nextTimer = 0;
  let nextWindow = 100;
  let nextId = 0;
  const timers = new Map();
  const windows = [];
  const closed = [];
  const prompts = createSitePrompts({
    openWindow:
      openWindow ??
      (async (requestId) => {
        windows.push({ id: ++nextWindow, requestId });
        return nextWindow;
      }),
    closeWindow: async (id) => void closed.push(id),
    randomId: () => `request-${++nextId}`,
    setTimeout(run, ms) {
      timers.set(++nextTimer, { at: now + ms, run });
      return nextTimer;
    },
    clearTimeout: (id) => void timers.delete(id),
  });
  const local = memoryArea();
  const session = memoryArea();
  const deps = {
    prompts,
    ownOrigins,
    builtInBlocked,
    readMode: async () => mode,
    readSites: () => readSiteLists(local),
    readOnceSites: (threadId) => readOnceSites(session, threadId),
    allowSiteOnce: (threadId, origin) =>
      allowSiteOnce(session, threadId, origin),
    allowSite: (origin) => allowSite(local, origin),
  };
  const idle = async () => {
    for (let turn = 0; turn < 20; turn += 1) await settle();
  };
  const check = (url, extra = {}, signal = new AbortController().signal) =>
    checkSiteAccess(
      { threadId: "thread-1", action: "read", url, ...extra },
      signal,
      deps,
    );
  const answer = async (answer, window = windows.at(-1)) => {
    const accepted = prompts.answer(window.requestId, window.id, answer);
    await idle();
    return accepted;
  };
  const advance = async (ms) => {
    await idle();
    now += ms;
    for (const [id, timer] of [...timers])
      if (timer.at <= now) {
        timers.delete(id);
        timer.run();
      }
    await idle();
  };
  return {
    prompts,
    windows,
    closed,
    local,
    session,
    deps,
    timers,
    idle,
    check,
    answer,
    advance,
  };
}

/** Whether a promise has resolved yet, and with what. */
function watch(promise) {
  const seen = { done: false };
  void promise.then((value) => Object.assign(seen, { done: true, value }));
  return seen;
}

const allowed = { ok: true };
const refused = (errorCode) => ({ ok: false, errorCode });

test("阻止名单优先于已允许", async () => {
  const url = "https://bank.example/account";
  assert.equal(
    siteDecision(
      url,
      store({
        blockedHosts: ["bank.example"],
        allowedOrigins: ["https://bank.example"],
      }),
    ),
    "blocked",
  );
  const t = setup();
  await allowSite(t.local, "https://bank.example");
  await allowSiteOnce(t.session, "thread-1", "https://bank.example");
  assert.deepEqual(await t.check(url), refused("SITE_BLOCKED"));
  // The user's own list wins the same way.
  await allowSite(t.local, "https://forum.example");
  await blockSite(t.local, "forum.example");
  assert.deepEqual(
    await t.check("https://forum.example/"),
    refused("SITE_BLOCKED"),
  );
  assert.equal(t.windows.length, 0);
});

test("chrome:/file:/扩展页为 restricted", async () => {
  for (const url of [
    "chrome://settings/",
    "chrome-extension://abcdefgh/permission.html",
    "file:///etc/passwd",
    "about:blank",
    "data:text/html,hi",
    "blob:https://site.example/1234",
    "view-source:https://site.example/",
    "javascript:alert(1)",
    "ftp://site.example/",
    "not a url",
    "",
    "https://app.example.net/dashboard",
    "https://APP.example.net./dashboard",
    "https://api.example.net/v1/threads",
    "https://chromewebstore.google.com/detail/x",
    "https://chrome.google.com/webstore/detail/x",
  ]) {
    // Not even a grant opens these.
    let origin = "null";
    try {
      origin = new URL(url).origin;
    } catch {}
    assert.equal(
      siteDecision(url, store({ allowedOrigins: [origin] })),
      "restricted",
      url,
    );
  }
  // Only those origins: another port or the rest of the host is a normal site.
  for (const url of [
    "https://app.example.net:8443/",
    "https://docs.example.net/",
    "https://chrome.google.com/intl/en/",
  ])
    assert.equal(siteDecision(url, store()), "ask", url);
  const t = setup();
  assert.deepEqual(await t.check(webOrigin), refused("RESTRICTED_PAGE"));
  assert.deepEqual(
    await t.check("chrome://settings/"),
    refused("RESTRICTED_PAGE"),
  );
  assert.equal(
    await requestSiteAccess(
      "file:///etc/passwd",
      "read",
      new AbortController().signal,
      { threadId: "thread-1", prompts: t.prompts },
    ),
    "deny",
  );
  assert.equal(t.windows.length, 0);
});

test("own web and api are restricted by host and port, any scheme or www", () => {
  // The agent must not drive the account that drives it, however the origin is
  // spelled: either scheme, with or without a leading www.
  for (const url of [
    "https://app.example.net/x",
    "http://app.example.net/x",
    "https://www.app.example.net/x",
    "http://www.app.example.net/",
    "https://app.example.net:443/",
    "http://app.example.net:80/",
    "https://api.example.net/v1",
    "http://api.example.net/v1",
    "https://www.api.example.net/",
  ])
    assert.equal(siteDecision(url, store()), "restricted", url);
  // Another port or a different host is a normal site, asked about as usual.
  for (const url of [
    "https://app.example.net:8443/",
    "https://docs.example.net/",
    "https://notapp.example.net/",
    "https://app.example.net.evil.test/",
  ])
    assert.equal(siteDecision(url, store()), "ask", url);
});

test("a local build restricts only its own ports, not every localhost port", () => {
  const dev = store({
    ownOrigins: ["http://localhost:3000", "http://localhost:3001"],
  });
  for (const url of ["http://localhost:3000/", "http://localhost:3001/v1"])
    assert.equal(siteDecision(url, dev), "restricted", url);
  // The dev server for the extension itself, and other local services, stay
  // ordinary sites.
  for (const url of ["http://localhost:3002/", "http://127.0.0.1:3000/"])
    assert.equal(siteDecision(url, dev), "ask", url);
});

test("dropping all once grants clears every thread", async () => {
  const session = memoryArea();
  await allowSiteOnce(session, "t1", "https://a.example");
  await allowSiteOnce(session, "t2", "https://b.example");
  await dropAllOnceSites(session);
  assert.deepEqual(await readOnceSites(session, "t1"), []);
  assert.deepEqual(await readOnceSites(session, "t2"), []);
});

test("grants are per origin: scheme, host and port", () => {
  const granted = store({ allowedOrigins: ["https://site.example"] });
  for (const url of [
    "https://site.example/a?b=1#c",
    "https://SITE.example:443/",
    "https://site.example./",
  ])
    assert.equal(siteDecision(url, granted), "allow", url);
  for (const url of [
    "http://site.example/",
    "https://site.example:8443/",
    "https://www.site.example/",
    "https://site.example.evil.test/",
    "https://site.example@evil.test/",
  ])
    assert.equal(siteDecision(url, granted), "ask", url);
});

test("a blocked host covers its subdomains and nothing that only looks like it", () => {
  const blocked = store({ blockedHosts: ["example.com", "Other.Example."] });
  for (const url of [
    "https://example.com/",
    "http://EXAMPLE.com:8080/x",
    "https://example.com./",
    "https://a.b.example.com/",
    "https://other.example/",
    "https://www.OTHER.example./",
    "https://user:pass@example.com/",
  ])
    assert.equal(siteDecision(url, blocked), "blocked", url);
  for (const url of [
    "https://notexample.com/",
    "https://example.com.evil.test/",
    "https://example.co/",
    "https://com/",
    "https://evil.test/example.com",
    "https://evil.test/?u=https://example.com",
  ])
    assert.equal(siteDecision(url, blocked), "ask", url);
});

test("a typed address becomes the host to block", () => {
  for (const [typed, host] of [
    ["example.com", "example.com"],
    ["  Example.COM.  ", "example.com"],
    ["https://www.example.com/a?b=1", "www.example.com"],
    ["example.com:8080/path", "example.com"],
    ["*.example.com", "example.com"],
    ["localhost:5000", "localhost"],
    ["例子.台灣", new URL("http://例子.台灣").hostname],
  ])
    assert.equal(blockedHostFrom(typed), host, typed);
  for (const typed of [
    "",
    "   ",
    "two words",
    "chrome://settings",
    "file:///etc/passwd",
    "mailto:a@example.com",
    "https://",
    "*",
    "exa*mple.com",
    ".",
  ])
    assert.equal(blockedHostFrom(typed), null, typed);
});

test("the built-in list is plain host names in its four groups", () => {
  assert.deepEqual(Object.keys(BLOCKED_SITES), [
    "banking",
    "payment",
    "adult",
    "piracy",
  ]);
  const hosts = Object.values(BLOCKED_SITES).flat();
  for (const host of hosts) {
    assert.equal(blockedHostFrom(host), host, host);
    assert.ok(host.includes("."), host);
  }
  assert.equal(new Set(hosts).size, hosts.length);
  const builtIn = store({ blockedHosts: hosts });
  // A payment host does not take its whole domain with it.
  for (const url of [
    "https://www.google.com/",
    "https://www.amazon.com/",
    "https://docs.stripe.com/",
    "https://www.jd.com/",
    "https://line.me/",
    "https://www.post.gov.tw/",
    "https://github.com/",
    "https://en.wikipedia.org/",
  ])
    assert.equal(siteDecision(url, builtIn), "ask", url);
  for (const url of [
    "https://www.paypal.com/",
    "https://pay.google.com/",
    "https://netbank.ctbcbank.com/",
  ])
    assert.equal(siteDecision(url, builtIn), "blocked", url);
});

test("skipping approvals allows unlisted sites, not blocked or restricted ones", () => {
  const skipping = store({
    skipAsking: true,
    blockedHosts: ["bank.example"],
  });
  assert.equal(siteDecision("https://site.example/", skipping), "allow");
  assert.equal(
    siteDecision("https://login.bank.example/", skipping),
    "blocked",
  );
  for (const url of [
    "https://app.example.net/x",
    "https://chromewebstore.google.com/detail/x",
    "chrome://settings/",
  ])
    assert.equal(siteDecision(url, skipping), "restricted", url);
});

test("in skip mode nothing is asked and no grant is kept", async () => {
  const t = setup({ mode: "skip" });
  const first = watch(t.check("https://site.example/"));
  await t.idle();
  assert.equal(t.windows.length, 0);
  assert.deepEqual(first.value, allowed);
  assert.deepEqual(
    await t.check("https://bank.example/"),
    refused("SITE_BLOCKED"),
  );
  assert.deepEqual(await t.check(webOrigin), refused("RESTRICTED_PAGE"));
  assert.equal(t.local.items.size + t.session.items.size, 0);
});

test("allowing once is remembered for that thread only, until its run ends", async () => {
  const t = setup();
  const first = t.check("https://site.example/a");
  await t.idle();
  assert.equal(t.windows.length, 1);
  await t.answer("once");
  assert.deepEqual(await first, allowed);
  assert.deepEqual(await t.check("https://site.example/b"), allowed);
  assert.equal(t.windows.length, 1);
  assert.deepEqual((await readSiteLists(t.local)).allowed, []);

  const other = t.check("https://site.example/", { threadId: "thread-2" });
  await t.idle();
  assert.equal(t.windows.length, 2);
  await t.answer("once");
  assert.deepEqual(await other, allowed);

  await dropOnceSites(t.session, "thread-1");
  assert.deepEqual(await readOnceSites(t.session, "thread-1"), []);
  assert.deepEqual(await readOnceSites(t.session, "thread-2"), [
    "https://site.example",
  ]);
  const again = watch(t.check("https://site.example/a"));
  await t.idle();
  assert.equal(t.windows.length, 3);
  assert.equal(again.done, false);
});

test("always allowing a site is kept for every thread until removed", async () => {
  const t = setup();
  const first = t.check("https://site.example:8443/a?q=1");
  await t.idle();
  await t.answer("site");
  assert.deepEqual(await first, allowed);
  assert.deepEqual((await readSiteLists(t.local)).allowed, [
    "https://site.example:8443",
  ]);
  assert.deepEqual(
    await t.check("https://site.example:8443/", { threadId: "thread-2" }),
    allowed,
  );
  await removeAllowedSite(t.local, "https://site.example:8443");
  assert.deepEqual((await readSiteLists(t.local)).allowed, []);
});

test("changes to the lists made together are all kept", async () => {
  const local = memoryArea();
  const session = memoryArea();
  await Promise.all([
    allowSite(local, "https://a.example"),
    allowSite(local, "https://b.example"),
    allowSite(local, "https://a.example"),
    blockSite(local, "c.example"),
    blockSite(local, "d.example"),
    allowSiteOnce(session, "t1", "https://a.example"),
    allowSiteOnce(session, "t2", "https://b.example"),
  ]);
  await unblockSite(local, "c.example");
  assert.deepEqual(await readSiteLists(local), {
    allowed: ["https://a.example", "https://b.example"],
    blocked: ["d.example"],
  });
  assert.deepEqual(await readOnceSites(session, "t1"), ["https://a.example"]);
  assert.deepEqual(await readOnceSites(session, "t2"), ["https://b.example"]);
});

test("a refusal allows nothing and asks again next time", async () => {
  const t = setup();
  const first = t.check("https://site.example/");
  await t.idle();
  await t.answer("deny");
  assert.deepEqual(await first, refused("NOT_ALLOWED"));
  assert.deepEqual(t.closed, [t.windows[0].id]);
  assert.equal(t.local.items.size + t.session.items.size, 0);
  void t.check("https://site.example/");
  await t.idle();
  assert.equal(t.windows.length, 2);
});

test("关闭窗口视为 deny", async () => {
  const t = setup();
  const result = t.check("https://site.example/");
  await t.idle();
  t.prompts.windowClosed(999);
  t.prompts.windowClosed(t.windows[0].id);
  assert.deepEqual(await result, refused("NOT_ALLOWED"));
  assert.equal(t.timers.size, 0);
  assert.equal(t.prompts.view(t.windows[0].requestId, t.windows[0].id), null);
  assert.equal(await t.answer("site"), false);
  assert.deepEqual((await readSiteLists(t.local)).allowed, []);
});

test("a window closed before it was reported open is a refusal too", async () => {
  let opened;
  const t = setup({
    openWindow: () => new Promise((resolve) => (opened = resolve)),
  });
  const result = t.check("https://site.example/");
  await t.idle();
  t.prompts.windowClosed(7);
  opened(7);
  assert.deepEqual(await result, refused("NOT_ALLOWED"));
});

test("a window that cannot be opened allows nothing", async () => {
  const t = setup({
    openWindow: async () => {
      throw new Error("no window");
    },
  });
  assert.deepEqual(
    await t.check("https://site.example/"),
    refused("NOT_ALLOWED"),
  );
  assert.equal(t.timers.size, 0);
});

test("150 秒为 timeout", async () => {
  const t = setup();
  const result = watch(t.check("https://site.example/"));
  await t.advance(149_999);
  assert.equal(result.done, false);
  await t.advance(1);
  assert.deepEqual(result.value, refused("PERMISSION_TIMEOUT"));
  assert.deepEqual(t.closed, [t.windows[0].id]);
  assert.equal(await t.answer("site"), false);
  assert.deepEqual((await readSiteLists(t.local)).allowed, []);
});

test("an aborted call closes the window and ends with the abort's code", async () => {
  const t = setup();
  const controller = new AbortController();
  const result = t.check("https://site.example/", {}, controller.signal);
  await t.idle();
  controller.abort("CANCELLED");
  assert.deepEqual(await result, refused("CANCELLED"));
  assert.deepEqual(t.closed, [t.windows[0].id]);
  assert.equal(await t.answer("site"), false);

  // Already aborted: nothing is asked.
  assert.deepEqual(
    await t.check("https://site.example/", {}, controller.signal),
    refused("CANCELLED"),
  );
  assert.equal(t.windows.length, 1);
});

test("an abort before the window opened still closes it", async () => {
  let opened;
  const t = setup({
    openWindow: () => new Promise((resolve) => (opened = resolve)),
  });
  const controller = new AbortController();
  const result = t.check("https://site.example/", {}, controller.signal);
  await t.idle();
  controller.abort("TIMEOUT");
  assert.deepEqual(await result, refused("TIMEOUT"));
  opened(7);
  await t.idle();
  assert.deepEqual(t.closed, [7]);
});

test("requests for one thread and origin share a window and its answer", async () => {
  const t = setup();
  const first = t.check("https://site.example/a");
  const second = t.check("https://site.example/b", { action: "screenshot" });
  await t.idle();
  assert.equal(t.windows.length, 1);
  await t.answer("once");
  assert.deepEqual(await first, allowed);
  assert.deepEqual(await second, allowed);
});

test("an aborted request leaves the shared window to the others", async () => {
  const t = setup();
  const controller = new AbortController();
  const first = t.check("https://site.example/a", {}, controller.signal);
  const second = watch(t.check("https://site.example/b"));
  await t.idle();
  controller.abort("CANCELLED");
  assert.deepEqual(await first, refused("CANCELLED"));
  assert.deepEqual(t.closed, []);
  assert.equal(second.done, false);
  await t.answer("once");
  assert.deepEqual(second.value, allowed);
});

test("an answer settles only the request its window was shown for", async () => {
  const t = setup();
  const one = watch(t.check("https://one.example/"));
  await t.idle();
  const two = watch(t.check("https://two.example/"));
  await t.idle();
  const three = watch(
    t.check("https://one.example/", { threadId: "thread-2" }),
  );
  await t.idle();
  assert.equal(t.windows.length, 3);
  const [first, second] = t.windows;
  // A request id does not count from another request's window.
  assert.equal(t.prompts.answer(first.requestId, second.id, "site"), false);
  assert.equal(t.prompts.view(first.requestId, second.id), null);
  await t.idle();
  assert.equal(one.done || two.done || three.done, false);
  assert.equal(await t.answer("once", second), true);
  assert.deepEqual(two.value, allowed);
  assert.equal(one.done || three.done, false);
});

test("a window left over from before a worker restart grants nothing", async () => {
  const before = setup();
  void before.check("https://site.example/");
  await before.idle();
  const left = before.windows[0];
  const after = setup();
  assert.equal(after.prompts.view(left.requestId, left.id), null);
  assert.equal(after.prompts.answer(left.requestId, left.id, "site"), false);
  await after.idle();
  assert.equal(after.local.items.size + after.session.items.size, 0);
});

test("only this extension's permission page is heard", async () => {
  const t = setup();
  const result = watch(t.check("https://site.example/a?q=secret"));
  await t.idle();
  const [{ id: windowId, requestId }] = t.windows;
  const own = {
    extensionId: "me",
    pageUrl: "chrome-extension://me/permission.html",
  };
  const sender = {
    id: "me",
    url: `${own.pageUrl}?request=${requestId}`,
    frameId: 0,
    tab: { windowId },
  };
  const view = { type: PROMPT_VIEW_MESSAGE, request: requestId };
  const grant = {
    type: PROMPT_ANSWER_MESSAGE,
    request: requestId,
    answer: "site",
  };
  for (const wrong of [
    // A content script of this extension carries the web page's address.
    { ...sender, url: `https://site.example/permission.html` },
    { ...sender, id: "another" },
    { ...sender, url: `chrome-extension://me/sidepanel.html?request=x` },
    { ...sender, url: `chrome-extension://other/permission.html` },
    { ...sender, url: `${own.pageUrl}?request=request-999` },
    { ...sender, url: own.pageUrl },
    { ...sender, url: undefined },
    { ...sender, tab: undefined },
    { ...sender, frameId: 3 },
  ])
    for (const message of [view, grant])
      assert.equal(
        handlePromptMessage(t.prompts, message, wrong, own),
        undefined,
      );
  // The right page and request, but not the window it was shown in.
  const moved = { ...sender, tab: { windowId: windowId + 1 } };
  assert.deepEqual(handlePromptMessage(t.prompts, view, moved, own), {
    view: null,
  });
  assert.deepEqual(handlePromptMessage(t.prompts, grant, moved, own), {
    accepted: false,
  });
  for (const message of [
    null,
    "text",
    { type: "other", request: requestId },
    { ...grant, answer: "always" },
    { ...grant, answer: "timeout" },
    { ...grant, request: 5 },
  ])
    assert.equal(
      handlePromptMessage(t.prompts, message, sender, own),
      undefined,
    );
  await t.idle();
  assert.equal(result.done, false);

  assert.deepEqual(handlePromptMessage(t.prompts, view, sender, own), {
    view: {
      url: "https://site.example/a?q=secret",
      origin: "https://site.example",
      action: "read",
    },
  });
  assert.deepEqual(handlePromptMessage(t.prompts, grant, sender, own), {
    accepted: true,
  });
  await t.idle();
  assert.deepEqual(result.value, allowed);
  assert.deepEqual(handlePromptMessage(t.prompts, grant, sender, own), {
    accepted: false,
  });
});

test("重定向到新源后重新判定且不返回内容", async () => {
  const t = setup();
  await allowSite(t.local, "https://site.example");
  /** As an action runs: check, act, check where it ended up. */
  async function read(url, finalUrl) {
    const before = await t.check(url);
    if (!before.ok) return before;
    const page = { url: finalUrl, text: "page text" };
    const after = await t.check(page.url);
    return after.ok ? { ok: true, result: page } : after;
  }
  const moved = read("https://site.example/", "https://other.example/login");
  await t.idle();
  assert.equal(t.windows.length, 1);
  assert.equal(
    t.prompts.view(t.windows[0].requestId, t.windows[0].id).origin,
    "https://other.example",
  );
  await t.answer("deny");
  assert.deepEqual(await moved, refused("NOT_ALLOWED"));
  // To a blocked or restricted page, without even asking.
  assert.deepEqual(
    await read("https://site.example/", "https://login.bank.example/"),
    refused("SITE_BLOCKED"),
  );
  assert.deepEqual(
    await read("https://site.example/", `${webOrigin}/dashboard`),
    refused("RESTRICTED_PAGE"),
  );
  assert.equal(t.windows.length, 1);
});

test("a site blocked while its question is open stays blocked", async () => {
  const t = setup();
  const result = t.check("https://site.example/");
  await t.idle();
  await blockSite(t.local, "site.example");
  await t.answer("site");
  assert.deepEqual(await result, refused("SITE_BLOCKED"));
});

test("every action has its words in the permission window", () => {
  const messages = JSON.parse(
    readFileSync(
      new URL("../public/_locales/en/messages.json", import.meta.url),
      "utf8",
    ),
  );
  const contract = readFileSync(
    new URL("../../../packages/contracts/src/browser.ts", import.meta.url),
    "utf8",
  );
  const list = /BROWSER_ACTIONS = \[([^\]]*)\]/.exec(contract)[1];
  const actions = [...list.matchAll(/"(\w+)"/g)].map((match) => match[1]);
  assert.ok(actions.length >= 7);
  for (const action of actions)
    assert.ok(messages[`siteAction_${action}`]?.message, action);
});
