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

const { captureSupport } = await load("../lib/capture-request.ts");
const { buildPageCapture } = await load("../lib/capture-message.ts");
const { siteDecision } = await load("../lib/site-policy.ts");
const { readWebMessage } = await load("../lib/delivery.ts");
const {
  runPageRead,
  createPins,
  createNavigationLog,
  consentAllows,
  captureHostMessage,
  currentPageTitle,
  createPageTitleFeed,
  pageTitleLine,
  CONSENT_VERSION,
  MAX_PINS,
  PAGE_TITLE_MAX_CHARS,
} = await load("../lib/page-read.ts");

const URL_A = "https://example.com/a";
const request = (over = {}) => ({
  id: "read-1",
  pinId: "pin-1",
  want: "text",
  ...over,
});

function harness(over = {}) {
  const calls = [];
  const state = {
    consent: 2,
    agrees: true,
    allSites: true,
    pins: { "pin-1": { tabId: 7, url: URL_A } },
    // Tabs answer by id; a later switch to another tab changes nothing here.
    tabs: { 7: { url: URL_A, title: "A", active: false } },
    approved: true,
    allows: true,
    ownOrigins: ["https://sourceweft.com", "https://api.sourceweft.com"],
    blockedHosts: ["chase.com"],
    read: { url: URL_A, title: "A", selection: "", articleText: "body" },
    // Whether the tab navigated since the pin, by call (1st, 2nd, ...).
    navigated: () => false,
    ...over,
  };
  const record =
    (name, value) =>
    async (...args) => {
      calls.push(name);
      return value(...args);
    };
  const deps = {
    rules: { captureSupport, buildPageCapture, siteDecision },
    pin: record("pin", (pinId) => state.pins[pinId]),
    consent: record("consent", () => state.consent),
    askConsent: record("askConsent", () => state.agrees),
    allSites: record("allSites", () => state.allSites),
    tab: record("tab", (tabId) =>
      typeof state.tabs === "function"
        ? state.tabs(tabId)
        : (state.tabs[tabId] ?? null),
    ),
    sites: record("sites", () => ({
      ownOrigins: state.ownOrigins,
      blockedHosts: state.blockedHosts,
    })),
    siteApproved: record("siteApproved", () => state.approved),
    askSite: record("askSite", () => state.allows),
    read: record("read", () => state.read),
    navigatedSince: record("navigatedSince", (tabId, mark) =>
      state.navigated(tabId, mark),
    ),
  };
  return { calls, deps, state };
}

const ok = (pages) => ({
  type: "sourceweft:page-read-result",
  version: 1,
  id: "read-1",
  status: "ok",
  pages,
});
const failed = (status) => ({
  type: "sourceweft:page-read-result",
  version: 1,
  id: "read-1",
  status,
});

test("reads the pinned tab after the person switched to another one", async () => {
  const { deps } = harness();
  assert.deepEqual(
    await runPageRead(request(), deps),
    ok([
      { kind: "page", url: URL_A, title: "A", text: "body", truncated: false },
    ]),
  );
});

test("selected text comes first", async () => {
  const { deps } = harness({
    read: {
      url: URL_A,
      title: "A",
      selection: " chosen ",
      articleText: "body",
    },
  });
  const result = await runPageRead(request(), deps);
  assert.equal(result.pages[0].kind, "selection");
  assert.equal(result.pages[0].text, "chosen");
});

test("text over the total limit is cut and marked", async () => {
  const { deps } = harness({
    read: {
      url: URL_A,
      title: "A",
      selection: "",
      articleText: "x".repeat(60_001),
    },
  });
  const [page] = (await runPageRead(request(), deps)).pages;
  assert.equal(page.text.length, 60_000);
  assert.equal(page.truncated, true);
});

test("a pinned tab that went elsewhere or closed is page_changed", async () => {
  const moved = harness({
    tabs: { 7: { url: "https://example.com/b", title: "B" } },
  });
  assert.deepEqual(
    await runPageRead(request(), moved.deps),
    failed("page_changed"),
  );
  assert.equal(moved.calls.includes("read"), false);

  const closed = harness({ tabs: {} });
  assert.deepEqual(
    await runPageRead(request(), closed.deps),
    failed("page_changed"),
  );
  assert.equal(closed.calls.includes("read"), false);
});

test("a page that moves while the site question is open is page_changed", async () => {
  let seen = 0;
  const { deps, calls } = harness({
    approved: false,
    tabs: () => {
      seen += 1;
      return { url: seen === 1 ? URL_A : "https://example.com/b", title: "A" };
    },
  });
  assert.deepEqual(await runPageRead(request(), deps), failed("page_changed"));
  assert.equal(calls.includes("read"), false);
});

test("a page that moves during extraction is page_changed", async () => {
  const { deps } = harness({
    read: {
      url: "https://example.com/b",
      title: "B",
      selection: "",
      articleText: "b",
    },
  });
  assert.deepEqual(await runPageRead(request(), deps), failed("page_changed"));
});

test("only a # change still counts as the same page", async () => {
  const { deps } = harness({
    tabs: { 7: { url: `${URL_A}#part-2`, title: "A" } },
    read: {
      url: `${URL_A}#part-3`,
      title: "A",
      selection: "",
      articleText: "body",
    },
  });
  assert.equal((await runPageRead(request(), deps)).status, "ok");
});

test("an unknown pin is page_changed without asking anything", async () => {
  const { deps, calls } = harness({ consent: 1, pins: {} });
  assert.deepEqual(
    await runPageRead(request({ pinId: "gone" }), deps),
    failed("page_changed"),
  );
  assert.deepEqual(calls, ["pin"]);
});

test("a pin taken without access to the address or a navigation mark cannot be vouched for", async () => {
  const { deps, calls } = harness({ pins: { "pin-1": { tabId: 7 } } });
  assert.deepEqual(await runPageRead(request(), deps), failed("page_changed"));
  assert.equal(calls.includes("read"), false);
});

// The first read after all-sites access is granted: the pin was taken before
// the address could be seen.
const UNSEEN = { "pin-1": { tabId: 7, navigation: 3 } };

test("a pin taken without access to the address is read when the tab has not navigated since", async () => {
  const marks = [];
  const { deps } = harness({
    pins: UNSEEN,
    navigated: (tabId, mark) => {
      marks.push([tabId, mark]);
      return false;
    },
  });
  assert.deepEqual(
    await runPageRead(request(), deps),
    ok([
      { kind: "page", url: URL_A, title: "A", text: "body", truncated: false },
    ]),
  );
  // Checked before the questions and again after them.
  assert.deepEqual(marks, [
    [7, 3],
    [7, 3],
  ]);
});

test("a pin taken without access to the address is page_changed once the tab navigated", async () => {
  const { deps, calls } = harness({ pins: UNSEEN, navigated: () => true });
  assert.deepEqual(await runPageRead(request(), deps), failed("page_changed"));
  assert.equal(calls.includes("askSite"), false);
  assert.equal(calls.includes("read"), false);
});

test("a pin taken without access to the address is page_changed when the tab navigates during the site question", async () => {
  let call = 0;
  const { deps, calls } = harness({
    pins: UNSEEN,
    approved: false,
    navigated: () => (call += 1) > 1,
  });
  assert.deepEqual(await runPageRead(request(), deps), failed("page_changed"));
  assert.equal(calls.includes("askSite"), true);
  assert.equal(calls.includes("read"), false);
});

test("a pin taken without access to the address keeps the address first seen", async () => {
  // The tab reports another page at the second check, with no navigation
  // seen: still page_changed.
  let seen = 0;
  const moved = harness({
    pins: UNSEEN,
    tabs: () => {
      seen += 1;
      return { url: seen === 1 ? URL_A : "https://example.com/b", title: "A" };
    },
  });
  assert.deepEqual(
    await runPageRead(request(), moved.deps),
    failed("page_changed"),
  );
  assert.equal(moved.calls.includes("read"), false);

  // The script reports another page than the tab did.
  const elsewhere = harness({
    pins: UNSEEN,
    read: {
      url: "https://example.com/b",
      title: "B",
      selection: "",
      articleText: "b",
    },
  });
  assert.deepEqual(
    await runPageRead(request(), elsewhere.deps),
    failed("page_changed"),
  );

  // Only a # change still counts as the same page.
  const hash = harness({
    pins: UNSEEN,
    read: { url: `${URL_A}#x`, title: "A", selection: "", articleText: "b" },
  });
  assert.equal((await runPageRead(request(), hash.deps)).status, "ok");
});

test("the navigation log counts loads and address changes per tab, needing no address", () => {
  const log = createNavigationLog();
  const mark = log.mark();
  assert.equal(log.since(7, mark), false);
  // Title and completion changes are not navigations.
  log.seen(7, { title: "x" });
  log.seen(7, { status: "complete" });
  log.seen(8, { status: "loading" });
  assert.equal(log.since(7, mark), false);
  // Without host access Chrome hides the url but still says it is loading.
  log.seen(7, { status: "loading" });
  assert.equal(log.since(7, mark), true);
  const later = log.mark();
  log.seen(7, { url: "https://example.com/c" });
  assert.equal(log.since(7, later), true);
  // Marks taken after a navigation start from there.
  assert.equal(log.since(7, log.mark()), false);
});

test("a blocked site is blocked without asking about the site", async () => {
  for (const url of [
    "https://www.chase.com/account",
    "https://mine.example.org/x",
    "https://sourceweft.com/dashboard",
  ]) {
    const { deps, calls } = harness({
      approved: false,
      blockedHosts: ["chase.com", "mine.example.org"],
      pins: { "pin-1": { tabId: 7, url } },
      tabs: { 7: { url, title: "T" } },
    });
    assert.deepEqual(
      await runPageRead(request(), deps),
      failed("blocked"),
      url,
    );
    assert.equal(calls.includes("siteApproved"), false);
    assert.equal(calls.includes("askSite"), false);
    assert.equal(calls.includes("read"), false);
  }
});

test("Chrome pages, the store, PDFs and videos are unsupported for text", async () => {
  for (const url of [
    "chrome://settings",
    "https://chromewebstore.google.com/detail/x",
    "https://example.com/paper.pdf",
    "https://www.youtube.com/watch?v=abc",
  ]) {
    const { deps, calls } = harness({
      pins: { "pin-1": { tabId: 7, url } },
      tabs: { 7: { url, title: "T" } },
    });
    assert.deepEqual(
      await runPageRead(request(), deps),
      failed("unsupported"),
      url,
    );
    assert.equal(calls.includes("read"), false);
  }
  // A page whose address the extension cannot see at all.
  const hidden = harness({ tabs: { 7: { title: "T" } } });
  assert.deepEqual(
    await runPageRead(request(), hidden.deps),
    failed("unsupported"),
  );
});

test("with consent 1 the new consent is asked first; a no is declined", async () => {
  const { deps, calls } = harness({ consent: 1, agrees: false });
  assert.deepEqual(await runPageRead(request(), deps), failed("declined"));
  assert.deepEqual(calls, ["pin", "consent", "askConsent"]);
});

test("with consent 1 a yes to the new consent goes on to read", async () => {
  const { deps, calls } = harness({ consent: 1 });
  assert.equal((await runPageRead(request(), deps)).status, "ok");
  assert.equal(calls.filter((name) => name === "askConsent").length, 1);
});

test("consent 2 is not asked again", async () => {
  const { deps, calls } = harness();
  await runPageRead(request(), deps);
  assert.equal(calls.includes("askConsent"), false);
});

test("the manual buttons work with consent 1 or 2, the agent only with 2", () => {
  assert.equal(CONSENT_VERSION, 2);
  assert.equal(consentAllows(1, "manual"), true);
  assert.equal(consentAllows(2, "manual"), true);
  assert.equal(consentAllows(undefined, "manual"), false);
  assert.equal(consentAllows(1, "agent"), false);
  assert.equal(consentAllows(2, "agent"), true);
  assert.equal(consentAllows("2", "agent"), false);
});

test("without the all-sites permission nothing is read", async () => {
  const { deps, calls } = harness({ allSites: false });
  assert.deepEqual(await runPageRead(request(), deps), failed("declined"));
  assert.equal(calls.includes("tab"), false);
});

test("a site already allowed is not asked about again", async () => {
  const { deps, calls } = harness({ approved: true });
  await runPageRead(request(), deps);
  assert.equal(calls.includes("askSite"), false);
});

test("a new site is asked about; a no is declined", async () => {
  const yes = harness({ approved: false });
  assert.equal((await runPageRead(request(), yes.deps)).status, "ok");
  assert.equal(yes.calls.includes("askSite"), true);

  const no = harness({ approved: false, allows: false });
  assert.deepEqual(await runPageRead(request(), no.deps), failed("declined"));
  assert.equal(no.calls.includes("read"), false);
});

test("the checks run in the planned order", async () => {
  const { deps, calls } = harness({ consent: 1, approved: false });
  await runPageRead(request(), deps);
  assert.deepEqual(calls, [
    "pin",
    "consent",
    "askConsent",
    "allSites",
    "tab",
    "sites",
    "siteApproved",
    "askSite",
    "tab",
    "read",
  ]);
});

test("a page with no text is no_text, and a thrown error is failed", async () => {
  const empty = harness({
    read: { url: URL_A, title: "A", selection: "", articleText: "  " },
  });
  assert.deepEqual(await runPageRead(request(), empty.deps), failed("no_text"));

  const broken = harness();
  broken.deps.read = async () => {
    throw new Error("no frame");
  };
  assert.deepEqual(await runPageRead(request(), broken.deps), failed("failed"));
});

test("kinds this version does not read are unsupported without asking", async () => {
  const { deps, calls } = harness({ consent: 1 });
  assert.deepEqual(
    await runPageRead(request({ want: "screenshot" }), deps),
    failed("unsupported"),
  );
  assert.deepEqual(calls, []);
});

test("pins keep the latest ten", () => {
  assert.equal(MAX_PINS, 10);
  const pins = createPins();
  for (let n = 0; n < 12; n += 1) pins.add(`p${n}`, { tabId: n });
  assert.equal(pins.get("p0"), undefined);
  assert.equal(pins.get("p1"), undefined);
  assert.deepEqual(pins.get("p2"), { tabId: 2 });
  assert.deepEqual(pins.get("p11"), { tabId: 11 });
  // Pinning an id again makes it the newest.
  pins.add("p2", { tabId: 22 });
  pins.add("p12", { tabId: 12 });
  assert.deepEqual(pins.get("p2"), { tabId: 22 });
  assert.equal(pins.get("p3"), undefined);
});

test("the panel says it reads text", () => {
  assert.deepEqual(captureHostMessage(), {
    type: "sourceweft:capture-host",
    version: 1,
    pageRead: ["text"],
  });
});

const expected = { origin: "https://app.test", frame: "frame" };
const from = (data) => ({ origin: expected.origin, source: "frame", data });

test("pin and read messages are read; unknown versions or wants are ignored", () => {
  assert.deepEqual(
    readWebMessage(
      from({ type: "sourceweft:page-pin", version: 1, pinId: "p" }),
      expected,
    ),
    { type: "page-pin", pinId: "p" },
  );
  assert.deepEqual(
    readWebMessage(
      from({
        type: "sourceweft:page-read",
        version: 1,
        id: "r",
        pinId: "p",
        want: "text",
      }),
      expected,
    ),
    { type: "page-read", id: "r", pinId: "p", want: "text" },
  );
  for (const data of [
    { type: "sourceweft:page-pin", version: 2, pinId: "p" },
    { type: "sourceweft:page-pin", version: 1, pinId: "" },
    { type: "sourceweft:page-pin", version: 1, pinId: "p", url: URL_A },
    {
      type: "sourceweft:page-read",
      version: 2,
      id: "r",
      pinId: "p",
      want: "text",
    },
    {
      type: "sourceweft:page-read",
      version: 1,
      id: "r",
      pinId: "p",
      want: "video",
    },
    { type: "sourceweft:page-read", version: 1, id: "r", pinId: "p" },
    {
      type: "sourceweft:page-read",
      version: 1,
      id: "x".repeat(101),
      pinId: "p",
      want: "text",
    },
    {
      type: "sourceweft:page-read",
      version: 1,
      id: "r",
      pinId: "p",
      want: "text",
      tabId: 3,
    },
  ]) {
    assert.equal(
      readWebMessage(from(data), expected),
      null,
      JSON.stringify(data),
    );
  }
});

test("an old web app's messages read as before", () => {
  assert.deepEqual(
    readWebMessage(
      from({ type: "sourceweft:capture-request", version: 1, action: "read" }),
      expected,
    ),
    { type: "request", action: "read" },
  );
  assert.deepEqual(
    readWebMessage(
      from({ type: "sourceweft:capture-listen", version: 1, listening: true }),
      expected,
    ),
    { type: "listening", listening: true },
  );
});

// Design 5.8: the title of the tab in front, told to the web app only when
// the agent could read that tab.
function titleHarness(over = {}) {
  const state = {
    consent: 2,
    allSites: true,
    tab: { url: URL_A, title: "Rust ownership explained" },
    ownOrigins: ["https://sourceweft.com", "https://api.sourceweft.com"],
    blockedHosts: ["chase.com"],
    ...over,
  };
  const asked = [];
  const deps = {
    rules: { siteDecision },
    consent: async () => state.consent,
    hasAllSites: async () => state.allSites,
    activeTab: async () => state.tab,
    sites: async () => ({
      ownOrigins: state.ownOrigins,
      blockedHosts: state.blockedHosts,
    }),
    // Nothing on the title's path may ask the person anything or read a page.
    askConsent: async () => asked.push("askConsent"),
    askSite: async () => asked.push("askSite"),
    read: async () => asked.push("read"),
  };
  return { deps, state, asked };
}

test("the page title is given when every check the agent's read makes passes", async () => {
  const { deps, asked } = titleHarness();
  assert.equal(await currentPageTitle(deps), "Rust ownership explained");
  assert.deepEqual(asked, []);
});

test("no page title without consent 2", async () => {
  for (const consent of [undefined, 1, 3]) {
    const { deps, asked } = titleHarness({ consent });
    assert.equal(await currentPageTitle(deps), null);
    assert.deepEqual(asked, []);
  }
});

test("no page title without the all-sites permission", async () => {
  const { deps } = titleHarness({ allSites: false });
  assert.equal(await currentPageTitle(deps), null);
});

test("no page title for a blocked site, built in or the person's own", async () => {
  // Built in.
  const builtIn = titleHarness({
    tab: { url: "https://www.chase.com/login", title: "Chase" },
  });
  assert.equal(await currentPageTitle(builtIn.deps), null);
  // A site the person set not to be read.
  const own = titleHarness({ blockedHosts: ["chase.com", "example.com"] });
  assert.equal(await currentPageTitle(own.deps), null);
});

test("no page title for SourceWeft's own pages or anything but http(s)", async () => {
  for (const url of [
    "https://sourceweft.com/dashboard",
    "chrome://settings",
    "file:///Users/me/notes.txt",
    "chrome-extension://abc/page.html",
    "https://chromewebstore.google.com/detail/x",
  ]) {
    const { deps } = titleHarness({ tab: { url, title: "Something" } });
    assert.equal(await currentPageTitle(deps), null, url);
  }
  const hidden = titleHarness({ tab: { title: "No address" } });
  assert.equal(await currentPageTitle(hidden.deps), null);
  const none = titleHarness({ tab: null });
  assert.equal(await currentPageTitle(none.deps), null);
});

test("a plain-http page gives its title too", async () => {
  const { deps } = titleHarness({
    tab: { url: "http://intranet.example/wiki", title: "Wiki" },
  });
  assert.equal(await currentPageTitle(deps), "Wiki");
});

test("the page title is one line of at most 200 characters, or none", async () => {
  assert.equal(PAGE_TITLE_MAX_CHARS, 200);
  const long = titleHarness({
    tab: { url: URL_A, title: `  One\n\ttwo\u0000 ${"x".repeat(300)} ` },
  });
  const title = await currentPageTitle(long.deps);
  assert.equal(title.length, 200);
  assert.ok(title.startsWith("One two x"));
  assert.doesNotMatch(title, /[\n\t\u0000]/);
  // A character is not cut in two.
  assert.equal(pageTitleLine(`${"x".repeat(199)}\u{1F600}`), "x".repeat(199));
  for (const empty of ["", "  ", undefined]) {
    const { deps } = titleHarness({ tab: { url: URL_A, title: empty } });
    assert.equal(await currentPageTitle(deps), null);
  }
});

test("a failing check gives no page title rather than an error", async () => {
  const { deps } = titleHarness();
  deps.activeTab = async () => {
    throw new Error("gone");
  };
  assert.equal(await currentPageTitle(deps), null);
});

test("the web app hears the new title after a tab switch, and only on a change", async () => {
  const posted = [];
  let title = "First";
  const feed = createPageTitleFeed({
    title: async () => title,
    post: (message) => posted.push(message),
  });
  await feed.refresh();
  // Same title again: nothing new to say.
  await feed.refresh();
  title = "Second tab";
  await feed.refresh();
  title = null;
  await feed.refresh();
  const message = (value) => ({
    type: "sourceweft:page-title",
    version: 1,
    title: value,
  });
  assert.deepEqual(posted, [
    message("First"),
    message("Second tab"),
    message(null),
  ]);
  // When the app starts listening it is told again, unchanged or not.
  await feed.refresh({ force: true });
  assert.deepEqual(posted.at(-1), message(null));
  assert.equal(posted.length, 4);
});

test("a slower, older title check never overwrites a newer one", async () => {
  const posted = [];
  const answers = [];
  const feed = createPageTitleFeed({
    title: () => new Promise((resolve) => answers.push(resolve)),
    post: (message) => posted.push(message.title),
  });
  const older = feed.refresh();
  const newer = feed.refresh();
  answers[1]("New tab");
  await newer;
  answers[0]("Old tab");
  await older;
  assert.deepEqual(posted, ["New tab"]);
});

test("a forced telling overtaken by a newer check still reaches the app", async () => {
  const posted = [];
  const answers = [];
  const feed = createPageTitleFeed({
    title: () => new Promise((resolve) => answers.push(resolve)),
    post: (message) => posted.push(message.title),
  });
  const first = feed.refresh();
  answers[0]("Same");
  await first;
  // The app starts listening again; a tab event overtakes that telling.
  const forced = feed.refresh({ force: true });
  const event = feed.refresh();
  answers[2]("Same");
  await event;
  answers[1]("Same");
  await forced;
  assert.deepEqual(posted, ["Same", "Same"]);
});
