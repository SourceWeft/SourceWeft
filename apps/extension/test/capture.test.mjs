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

const { isFresh, captureSupport, sanitizeUrl } = await load(
  "../lib/capture-request.ts",
);
const { buildPageCapture, buildScreenshotCapture, buildLinkCapture } =
  await load("../lib/capture-message.ts");
const { nodeToText } = await load("../lib/page-text.ts");
const { nextDelivery, readWebMessage } = await load("../lib/delivery.ts");
const { MANIFEST_ACCESS } = await load("../lib/manifest.ts");

test("a stashed request goes stale after five minutes", () => {
  const request = { at: 1_000 };
  assert.equal(isFresh(request, 1_000 + 300_000), true);
  assert.equal(isFresh(request, 1_000 + 300_001), false);
});

test("what a page allows depends on its address", () => {
  const cases = {
    "https://example.com/a": "ok",
    "http://localhost:3000/": "ok",
    "chrome://extensions": "unsupported",
    "chrome-extension://abc/page.html": "unsupported",
    "file:///tmp/a.html": "unsupported",
    "https://chromewebstore.google.com/detail/x": "unsupported",
    "https://chrome.google.com/webstore/detail/x": "unsupported",
    "https://www.youtube.com/watch?v=x": "link_only",
    "https://www.youtube.com/shorts/x": "link_only",
    "https://youtu.be/x": "link_only",
    "https://www.youtube.com/": "ok",
    "https://example.com/paper.PDF?download=1": "link_only",
    "not a url": "unsupported",
  };
  for (const [url, expected] of Object.entries(cases))
    assert.equal(captureSupport(url), expected, url);
});

test("an address leaves without its credentials", () => {
  assert.equal(
    sanitizeUrl("https://user:pw@example.com/a?q=1#h"),
    "https://example.com/a?q=1#h",
  );
});

const read = {
  url: "https://u:p@example.com/a",
  title: "T".repeat(300),
  selection: "",
  articleText: "The article.",
};

test("a selection wins over the article", () => {
  assert.deepEqual(
    buildPageCapture({ ...read, selection: " picked " }, "id1"),
    {
      type: "sourceweft:capture",
      version: 1,
      id: "id1",
      url: "https://example.com/a",
      title: "T".repeat(200),
      kind: "selection",
      text: "picked",
      truncated: false,
    },
  );
  assert.equal(buildPageCapture(read, "id2").kind, "page");
});

test("long text is cut and says so", () => {
  const message = buildPageCapture(
    { ...read, articleText: "a".repeat(59_999) + "😀" },
    "id",
  );
  assert.equal(message.text.length, 59_999);
  assert.equal(message.truncated, true);
});

test("a page without readable text is reported, not replaced", () => {
  for (const articleText of ["", "   \n "])
    assert.deepEqual(buildPageCapture({ ...read, articleText }, "id"), {
      error: "no_text",
    });
});

test("an address too long to send is refused", () => {
  const url = `https://example.com/${"a".repeat(4100)}`;
  assert.deepEqual(buildPageCapture({ ...read, url }, "id"), {
    error: "unsupported",
  });
});

test("screenshots and links carry the sanitized address", () => {
  const tab = { url: "https://u:p@example.com/", title: "A" };
  assert.deepEqual(
    buildScreenshotCapture(tab, "data:image/png;base64,aa", "s"),
    {
      type: "sourceweft:capture",
      version: 1,
      id: "s",
      url: "https://example.com/",
      title: "A",
      kind: "screenshot",
      image: "data:image/png;base64,aa",
    },
  );
  assert.equal(buildLinkCapture(tab, "l").kind, "link");
  assert.deepEqual(buildLinkCapture({ url: "mailto:a@b", title: "" }, "l"), {
    error: "unsupported",
  });
});

const element = (nodeName, ...childNodes) => ({
  nodeType: 1,
  nodeName,
  childNodes,
});
const text = (textContent) => ({ nodeType: 3, nodeName: "#text", textContent });

test("blocks become lines and form fields are left out", () => {
  const tree = element(
    "DIV",
    element("H1", text("Title")),
    element("P", text("One\n   two "), element("EM", text("three"))),
    element("TEXTAREA", text("typed secret")),
    element("SCRIPT", text("evil()")),
    element("SELECT", element("OPTION", text("choice"))),
    element("UL", element("LI", text("a")), element("LI", text("b"))),
    element("P", text("x"), element("BR"), text("y")),
    element("PRE", text("  keep\n  this")),
  );
  assert.equal(
    nodeToText(tree),
    "Title\n\nOne two three\n\na\n\nb\n\nx\ny\n\n  keep\n  this",
  );
});

test("a capture waits for the app, then for its receipt", () => {
  let delivery = { status: "pending", id: "1" };
  delivery = nextDelivery(delivery, { type: "timeout" });
  assert.equal(delivery.status, "pending");
  delivery = nextDelivery(delivery, { type: "listening", listening: true });
  assert.equal(delivery.status, "sent");
  assert.equal(
    nextDelivery(delivery, { type: "result", id: "2", accepted: true }).status,
    "sent",
  );
  assert.equal(
    nextDelivery(delivery, { type: "result", id: "1", accepted: true }).status,
    "done",
  );
  assert.deepEqual(
    nextDelivery(delivery, {
      type: "result",
      id: "1",
      accepted: false,
      reason: "limit",
    }),
    { status: "rejected", id: "1", reason: "limit" },
  );
  assert.equal(nextDelivery(delivery, { type: "timeout" }).status, "timeout");
});

test("only the framed app's own messages are read", () => {
  const frame = {};
  const expected = { origin: "https://web.example", frame };
  const message = {
    origin: expected.origin,
    source: frame,
    data: { type: "sourceweft:capture-listen", version: 1, listening: true },
  };
  assert.deepEqual(readWebMessage(message, expected), {
    type: "listening",
    listening: true,
  });
  assert.deepEqual(
    readWebMessage(
      {
        ...message,
        data: {
          type: "sourceweft:capture-result",
          version: 1,
          id: "1",
          accepted: false,
          reason: "limit",
        },
      },
      expected,
    ),
    { type: "result", id: "1", accepted: false, reason: "limit" },
  );
  const ask = (action, over = {}) =>
    readWebMessage(
      {
        ...message,
        ...over,
        data: { type: "sourceweft:capture-request", version: 1, action },
      },
      expected,
    );
  assert.deepEqual(ask("read"), { type: "request", action: "read" });
  assert.deepEqual(ask("screenshot"), {
    type: "request",
    action: "screenshot",
  });
  assert.equal(ask("link"), null);
  assert.equal(ask("read", { origin: "https://evil.example" }), null);
  for (const wrong of [
    { ...message, origin: "https://evil.example" },
    { ...message, source: {} },
    { ...message, data: null },
    { ...message, data: { type: "sourceweft:capture-listen", version: 2 } },
  ])
    assert.equal(readWebMessage(wrong, expected), null);
});

test("the build asks for nothing beyond capture on request", () => {
  assert.deepEqual(MANIFEST_ACCESS, {
    permissions: ["contextMenus", "activeTab", "scripting", "storage"],
    optional_host_permissions: ["<all_urls>"],
    commands: { _execute_action: {} },
  });
});
