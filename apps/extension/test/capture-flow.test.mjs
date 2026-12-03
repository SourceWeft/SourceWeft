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

const rules = {
  ...(await load("../lib/capture-request.ts")),
  ...(await load("../lib/capture-message.ts")),
};
const { runCapture, MAX_IMAGE_CHARS } = await load("../lib/capture-flow.ts");

const URL_A = "https://example.com/a";
const request = (over = {}) => ({
  action: "read",
  tabId: 7,
  windowId: 1,
  pageUrl: URL_A,
  at: 1_000,
  ...over,
});

function harness(over = {}) {
  const calls = [];
  const asked = [];
  const state = {
    consent: true,
    agrees: true,
    tab: { url: URL_A, title: "A", active: true },
    read: { url: URL_A, title: "A", selection: "", articleText: "body" },
    shots: {
      png: "data:image/png;base64,aa",
      jpeg: "data:image/jpeg;base64,bb",
    },
    ...over,
  };
  const record =
    (name, value) =>
    async (...args) => {
      calls.push(name);
      return typeof value === "function" ? value(...args) : value;
    };
  const deps = {
    rules,
    watch: () => ({ moved: () => false, stop: () => undefined }),
    now: () => 2_000,
    newId: () => "id",
    hasConsent: record("hasConsent", () => state.consent),
    askConsent: record("askConsent", () => state.agrees),
    tab: record("tab", () => state.tab),
    read: record("read", () => state.read),
    screenshot: record(
      "screenshot",
      (_windowId, format) => state.shots[format],
    ),
    siteApproved: record("siteApproved", (origin) => {
      asked.push(["known", origin]);
      return state.known ?? false;
    }),
    askSite: record("askSite", (origin) => {
      asked.push(["ask", origin]);
      return state.allows ?? true;
    }),
  };
  return { asked, calls, deps, state };
}

const touched = (calls) =>
  calls.filter((name) => ["tab", "read", "screenshot"].includes(name));

test("nothing is read before consent, and declining drops the request", async () => {
  const { calls, deps } = harness({ consent: false, agrees: false });
  assert.deepEqual(await runCapture(request(), deps), { error: "declined" });
  assert.deepEqual(touched(calls), []);
});

test("consent given then lets the same request through", async () => {
  const { calls, deps } = harness({ consent: false });
  const result = await runCapture(request(), deps);
  assert.equal(result.message.text, "body");
  assert.ok(calls.indexOf("askConsent") < calls.indexOf("tab"));
});

test("a stale request is ignored without asking anything", async () => {
  const { calls, deps } = harness();
  assert.deepEqual(await runCapture(request({ at: -400_000 }), deps), {
    error: "stale",
  });
  assert.deepEqual(calls, []);
});

test("a tab that moved on is not read", async () => {
  for (const tab of [
    { url: "https://example.com/b", title: "B", active: true },
    { url: URL_A, title: "A", active: false },
  ]) {
    const { calls, deps } = harness({ tab });
    assert.deepEqual(await runCapture(request(), deps), {
      error: "page_changed",
    });
    assert.deepEqual(touched(calls), ["tab"]);
  }
});

test("a screenshot taken while the tab changed is thrown away", async () => {
  const { deps, state } = harness();
  const original = deps.screenshot;
  deps.screenshot = async (...args) => {
    const image = await original(...args);
    state.tab = { url: URL_A, title: "A", active: false };
    return image;
  };
  assert.deepEqual(await runCapture(request({ action: "screenshot" }), deps), {
    error: "page_changed",
  });
});

test("a tab the extension cannot see asks for access", async () => {
  const { deps } = harness({ tab: { title: "", active: true } });
  assert.deepEqual(await runCapture(request(), deps), { error: "no_access" });
});

test("a link is saved by address without touching any page", async () => {
  const { calls, deps } = harness();
  const result = await runCapture(
    request({
      action: "link",
      linkUrl: "https://u:p@other.example/x",
      linkText: "Other",
    }),
    deps,
  );
  assert.equal(result.message.url, "https://other.example/x");
  assert.equal(result.message.title, "Other");
  assert.deepEqual(touched(calls), []);
});

test("videos and PDFs are offered as links, but can be screenshotted", async () => {
  const url = "https://example.com/p.pdf";
  const { deps } = harness({ tab: { url, title: "P", active: true } });
  assert.deepEqual(await runCapture(request({ pageUrl: url }), deps), {
    error: "link_only",
  });
  const shot = await runCapture(
    request({ pageUrl: url, action: "screenshot" }),
    deps,
  );
  assert.equal(shot.message.kind, "screenshot");
});

test("restricted pages are refused", async () => {
  const url = "chrome://extensions/";
  const { calls, deps } = harness({ tab: { url, title: "", active: true } });
  for (const action of ["read", "screenshot"])
    assert.deepEqual(
      await runCapture(request({ pageUrl: url, action }), deps),
      { error: "unsupported" },
    );
  assert.deepEqual(touched(calls), ["tab", "tab"]);
});

test("an oversized screenshot is sent as JPEG, or refused", async () => {
  const big = "data:image/png;base64," + "a".repeat(MAX_IMAGE_CHARS);
  const jpeg = harness({
    shots: { png: big, jpeg: "data:image/jpeg;base64,bb" },
  });
  const sent = await runCapture(request({ action: "screenshot" }), jpeg.deps);
  assert.equal(sent.message.image, "data:image/jpeg;base64,bb");
  const huge = harness({ shots: { png: big, jpeg: big } });
  assert.deepEqual(
    await runCapture(request({ action: "screenshot" }), huge.deps),
    { error: "too_large" },
  );
});

test("an injection that fails is reported", async () => {
  const { deps } = harness();
  deps.read = async () => {
    throw new Error("Cannot access contents of the page");
  };
  assert.deepEqual(await runCapture(request(), deps), { error: "failed" });
});

test("asked from the app, a page with no visible address is a restricted one", async () => {
  const { deps } = harness({ tab: { title: "", active: true } });
  assert.deepEqual(
    await runCapture(request({ pageUrl: "", fromApp: true }), deps),
    { error: "unsupported" },
  );
});

test("a request from the app reads a site only after it was allowed", async () => {
  const first = harness();
  const sent = await runCapture(request({ fromApp: true }), first.deps);
  assert.equal(sent.message.text, "body");
  assert.deepEqual(first.asked, [
    ["known", "https://example.com"],
    ["ask", "https://example.com"],
  ]);
  assert.ok(first.calls.indexOf("askSite") < first.calls.indexOf("read"));

  const known = harness({ known: true });
  await runCapture(
    request({ fromApp: true, action: "screenshot" }),
    known.deps,
  );
  assert.ok(!known.calls.includes("askSite"));
});

test("a site that is not allowed is neither read nor captured", async () => {
  for (const action of ["read", "screenshot"]) {
    const { calls, deps } = harness({ allows: false });
    assert.deepEqual(
      await runCapture(request({ fromApp: true, action }), deps),
      { error: "declined" },
    );
    assert.deepEqual(touched(calls), ["tab"]);
  }
});

test("a tab that moved while the question was open is not read", async () => {
  const { calls, deps, state } = harness();
  deps.askSite = async () => {
    state.tab = { url: "https://other.example/", title: "B", active: true };
    return true;
  };
  assert.deepEqual(await runCapture(request({ fromApp: true }), deps), {
    error: "page_changed",
  });
  assert.ok(!calls.includes("read"));
});

test("a menu click is its own permission for the site", async () => {
  const { calls, deps } = harness();
  await runCapture(request(), deps);
  assert.ok(!calls.includes("askSite") && !calls.includes("siteApproved"));
});

test("text from another page than the one asked about is dropped", async () => {
  for (const url of ["https://other.example/a", "https://example.com/b"]) {
    const { deps } = harness({
      read: { url, title: "X", selection: "", articleText: "secret" },
    });
    assert.deepEqual(await runCapture(request({ fromApp: true }), deps), {
      error: "page_changed",
    });
  }
  const hash = harness({
    read: { url: URL_A + "#part", title: "A", selection: "", articleText: "b" },
  });
  assert.equal((await runCapture(request(), hash.deps)).message.text, "b");
});

test("a screenshot is dropped if the tab moved at all while it was taken", async () => {
  const { deps } = harness();
  let moved = false;
  let stopped = 0;
  deps.watch = () => ({ moved: () => moved, stop: () => void (stopped += 1) });
  const original = deps.screenshot;
  deps.screenshot = async (...args) => {
    // Away and back again: the address afterwards looks unchanged.
    moved = true;
    return original(...args);
  };
  assert.deepEqual(await runCapture(request({ action: "screenshot" }), deps), {
    error: "page_changed",
  });
  assert.equal(stopped, 1);
});
