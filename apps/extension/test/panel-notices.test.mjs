import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// The side panel's capture wiring, run against a stand-in for the page and for
// the extension APIs. Its relative imports need real files, not data URLs.
const out = mkdtempSync(join(tmpdir(), "panel-"));
after(() => rmSync(out, { recursive: true, force: true }));
writeFileSync(join(out, "package.json"), '{"type":"module"}');
for (const name of [
  "entrypoints/sidepanel/capture",
  "entrypoints/sidepanel/overlays",
  "lib/capture-flow",
  "lib/capture-message",
  "lib/capture-request",
  "lib/delivery",
  "lib/guards",
  "entrypoints/sidepanel/page-read",
  "lib/page-read",
  "lib/site-policy",
  "lib/blocked-sites",
  "lib/control-state",
]) {
  const source = readFileSync(
    new URL(`../${name}.ts`, import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  const file = join(out, `${name}.js`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    outputText.replace(/(from\s+"\.{1,2}\/[^"]+)"/g, '$1.js"'),
  );
}

const elements = new Map();
const element = () => ({
  hidden: false,
  textContent: "",
  children: [],
  replaceChildren(...children) {
    this.children = children;
  },
  focus() {},
});
const byId = (id) => {
  if (!elements.has(id)) elements.set(id, element());
  return elements.get(id);
};
const event = { addListener() {}, removeListener() {} };
// Events a test can fire; every panel set up so far hears them.
const fired = {};
const recorded = (name) => ({
  addListener: (listener) => (fired[name] ??= []).push(listener),
  removeListener: (listener) => {
    fired[name] = (fired[name] ?? []).filter((each) => each !== listener);
  },
});
const fire = (name, ...args) => {
  for (const listener of fired[name] ?? []) listener(...args);
};
let tab = { id: 7, url: "https://example.com/a", title: "A", active: true };
let storedConsent = 1;
globalThis.document = { getElementById: byId, createElement: element };
globalThis.window = { setTimeout: () => 0, clearTimeout() {} };
globalThis.chrome = {
  i18n: { getMessage: (key) => key },
  storage: {
    local: {
      get: async (key) =>
        key === "captureConsent" ? { [key]: storedConsent } : {},
      set: async () => {},
      remove: async () => {},
    },
    session: {
      get: async () => ({}),
      remove: async () => {},
      onChanged: event,
    },
    onChanged: recorded("storage"),
  },
  permissions: { contains: async () => true, onAdded: event, onRemoved: event },
  tabs: {
    query: async () => [tab],
    get: async () => tab,
    onUpdated: recorded("updated"),
    onActivated: recorded("activated"),
    onRemoved: recorded("removed"),
  },
  windows: { getCurrent: async () => ({ id: 1 }) },
};

const { setUpCapture } = await import(
  pathToFileURL(join(out, "entrypoints/sidepanel/capture.js")).href
);
const settle = () => new Promise((resolve) => setImmediate(resolve));
const notice = () =>
  byId("capture-bar").hidden ? "" : byId("capture-status").textContent;

test("a site declined a moment ago is reported instead of silently ignored", async () => {
  byId("ask").hidden = true;
  byId("status").hidden = true;
  const capture = setUpCapture({ post() {} });
  await settle();
  const press = async () => {
    capture.onWebEvent({ type: "request", action: "read" });
    await settle();
  };

  await press();
  assert.equal(byId("ask").hidden, false);
  // Covered by the question, so out of the keyboard's reach too.
  assert.equal(byId("panel-bar").inert, true);
  byId("ask-decline").onclick();
  await settle();
  assert.equal(byId("panel-bar").inert, false);
  assert.equal(notice(), "");

  await press();
  assert.equal(byId("ask").hidden, true);
  assert.equal(notice(), "refusedRecently");
});

test("the bar stays inert until both overlays are gone", async () => {
  const { syncPanelBar } = await import(
    pathToFileURL(join(out, "entrypoints/sidepanel/overlays.js")).href
  );
  for (const [ask, status] of [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ]) {
    byId("ask").hidden = ask;
    byId("status").hidden = status;
    syncPanelBar();
    assert.equal(byId("panel-bar").inert, !(ask && status));
  }
});

test("the panel says it can read the page's text", async () => {
  const posted = [];
  const capture = setUpCapture({ post: (message) => posted.push(message) });
  await settle();
  capture.onWebEvent({ type: "listening", listening: true });
  assert.deepEqual(posted, [
    { type: "sourceweft:capture-host", version: 1, pageRead: ["text"] },
  ]);
});

test("consent 1: the agent's read asks the new consent, a no is declined, the buttons still work", async () => {
  byId("ask").hidden = true;
  byId("status").hidden = true;
  const posted = [];
  const capture = setUpCapture({ post: (message) => posted.push(message) });
  await settle();

  capture.onWebEvent({ type: "page-pin", pinId: "pin-1" });
  capture.onWebEvent({
    type: "page-read",
    id: "r1",
    pinId: "pin-1",
    want: "text",
  });
  await settle();
  await settle();
  assert.equal(byId("ask").hidden, false);
  assert.deepEqual(
    byId("ask-text").children.map((paragraph) => paragraph.textContent),
    ["consentAgent", "consentKept", "consentWhere", "consentVisible"],
  );
  byId("ask-decline").onclick();
  await settle();
  await settle();
  assert.deepEqual(posted, [
    {
      type: "sourceweft:page-read-result",
      version: 1,
      id: "r1",
      status: "declined",
    },
  ]);

  // The manual button is not held back by the refused new consent: it goes
  // straight to the question about the site.
  capture.onWebEvent({ type: "request", action: "read" });
  await settle();
  await settle();
  assert.equal(byId("ask").hidden, false);
  assert.deepEqual(
    byId("ask-text").children.map((paragraph) => paragraph.textContent),
    ["siteAsk"],
  );
  byId("ask-decline").onclick();
  await settle();
});

test("a read with a pin this panel never took is page_changed", async () => {
  const posted = [];
  const capture = setUpCapture({ post: (message) => posted.push(message) });
  await settle();
  capture.onWebEvent({
    type: "page-read",
    id: "r2",
    pinId: "elsewhere",
    want: "text",
  });
  await settle();
  await settle();
  assert.deepEqual(posted, [
    {
      type: "sourceweft:page-read-result",
      version: 1,
      id: "r2",
      status: "page_changed",
    },
  ]);
});

test("the app hears the title of the tab in front, and the new one after a switch", async () => {
  storedConsent = 2;
  const posted = [];
  const capture = setUpCapture({ post: (message) => posted.push(message) });
  await settle();
  const titles = () =>
    posted
      .filter((message) => message.type === "sourceweft:page-title")
      .map((message) => message.title);
  // Nothing is said before the app listens.
  assert.deepEqual(titles(), []);
  capture.onWebEvent({ type: "listening", listening: true });
  await settle();
  await settle();
  assert.deepEqual(titles(), ["A"]);

  tab = { id: 8, url: "https://example.org/b", title: "B page", active: true };
  fire("activated", { tabId: 8, windowId: 1 });
  await settle();
  await settle();
  assert.deepEqual(titles(), ["A", "B page"]);

  // A switch in another window says nothing.
  tab = { id: 9, url: "https://example.org/c", title: "C", active: true };
  fire("activated", { tabId: 9, windowId: 2 });
  await settle();
  await settle();
  assert.deepEqual(titles(), ["A", "B page"]);

  // A new title in the tab in front.
  tab = { ...tab, id: 8, title: "B, renamed", windowId: 1 };
  fire("updated", 8, { title: "B, renamed" }, tab);
  await settle();
  await settle();
  assert.deepEqual(titles(), ["A", "B page", "B, renamed"]);

  // The consent withdrawn: no title any more.
  storedConsent = 1;
  fire("storage", { captureConsent: { newValue: 1 } }, "local");
  await settle();
  await settle();
  assert.deepEqual(titles(), ["A", "B page", "B, renamed", null]);
  // Never an address.
  assert.ok(!JSON.stringify(posted).includes("example.org"));
  tab = { id: 7, url: "https://example.com/a", title: "A", active: true };
});

test("a pin taken before the address could be seen holds until its tab loads another page", async () => {
  storedConsent = 2;
  byId("ask").hidden = true;
  byId("status").hidden = true;
  const saved = tab;
  const posted = [];
  const capture = setUpCapture({ post: (message) => posted.push(message) });
  await settle();
  const results = () =>
    posted.filter((message) => message.type === "sourceweft:page-read-result");

  // Pinned while all-sites access was not held yet: Chrome hid the address.
  tab = { id: 7, title: "A", active: true };
  capture.onWebEvent({ type: "page-pin", pinId: "unseen-1" });
  capture.onWebEvent({ type: "page-pin", pinId: "unseen-2" });
  await settle();
  tab = saved;

  // The tab stayed put: the read goes on to the question about the site.
  capture.onWebEvent({
    type: "page-read",
    id: "r-stay",
    pinId: "unseen-1",
    want: "text",
  });
  await settle();
  await settle();
  assert.deepEqual(results(), []);
  assert.equal(byId("ask").hidden, false);
  assert.deepEqual(
    byId("ask-text").children.map((paragraph) => paragraph.textContent),
    ["siteAsk"],
  );
  byId("ask-decline").onclick();
  await settle();
  await settle();
  assert.equal(results().at(-1).status, "declined");

  // A load started in the tab since the pin (no address needed to see it).
  fire("updated", 7, { status: "loading" }, { ...tab, active: false });
  capture.onWebEvent({
    type: "page-read",
    id: "r-moved",
    pinId: "unseen-2",
    want: "text",
  });
  await settle();
  await settle();
  assert.deepEqual(results().at(-1), {
    type: "sourceweft:page-read-result",
    version: 1,
    id: "r-moved",
    status: "page_changed",
  });
});
