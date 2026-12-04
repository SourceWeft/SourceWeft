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
  MAX_PAGE_CHARS,
  classifyField,
  collectEntries,
  formatPage,
  readPage,
  scanSensitive,
} = await load("../lib/read-page.ts");

/** A fake accessibility node, as CDP's `Accessibility.getFullAXTree` returns. */
function node(nodeId, role, extra = {}) {
  const { name, value, backend, children } = extra;
  return {
    nodeId: String(nodeId),
    ignored: extra.ignored ?? false,
    role: { value: role },
    name: name === undefined ? undefined : { value: name },
    value: value === undefined ? undefined : { value },
    backendDOMNodeId: backend,
    childIds: (children ?? []).map(String),
  };
}

/** One frame whose tree is `nodes` and whose fields answer `describe` from
 * `attrs` keyed by backend node id. */
function io(nodes, attrs = {}) {
  return {
    frames: [{ url: "https://site.example/" }],
    axTree: async () => nodes,
    describe: async (backendNodeId) =>
      backendNodeId in attrs ? attrs[backendNodeId] : null,
  };
}

const text = (entries) =>
  entries
    .filter((entry) => entry.kind === "text")
    .map((entry) => entry.text)
    .join(" ");

test("classifyField detects secrets by type, autocomplete and name", () => {
  assert.equal(classifyField({ type: "password" }, ""), "password");
  assert.equal(classifyField({ autocomplete: "cc-number" }, ""), "card");
  assert.equal(classifyField({ autocomplete: "cc-csc" }, ""), "card");
  assert.equal(classifyField({ autocomplete: "one-time-code" }, ""), "otp");
  assert.equal(classifyField({ name: "cardNumber" }, ""), "card");
  assert.equal(classifyField({ id: "cvv" }, ""), "card");
  assert.equal(classifyField({}, "Security code"), "card");
  assert.equal(classifyField({ name: "otp_input" }, ""), "otp");
  assert.equal(classifyField({}, "Verification code"), "otp");
  assert.equal(classifyField({ name: "passportNo" }, ""), "id");
  assert.equal(classifyField({}, "Social Security Number"), "id");
  // Chinese labels for card, one-time code and identity documents.
  assert.equal(classifyField({}, "信用卡卡号"), "card");
  assert.equal(classifyField({}, "安全碼"), "card");
  assert.equal(classifyField({}, "验证码"), "otp");
  assert.equal(classifyField({}, "動態密碼"), "otp");
  assert.equal(classifyField({}, "身份证号"), "id");
  assert.equal(classifyField({}, "護照號碼"), "id");
  // Ordinary fields are not secrets.
  assert.equal(classifyField({ type: "text", name: "search" }, "Search"), null);
  assert.equal(classifyField({ name: "email" }, "Email"), null);
});

test("a read never contains a password, card or one-time-code value", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2, 3, 4, 5, 6] }),
    node(2, "StaticText", { name: "Please sign in and pay" }),
    node(3, "textbox", {
      name: "Password",
      value: "secret-pw-123",
      backend: 30,
    }),
    node(4, "textbox", {
      name: "Card number",
      value: "4111111111111111",
      backend: 40,
    }),
    node(5, "textbox", { name: "One-time code", value: "987654", backend: 50 }),
    node(6, "textbox", { name: "Email", value: "a@b.example", backend: 60 }),
  ];
  const attrs = {
    30: { type: "password" },
    40: { autocomplete: "cc-number", name: "cardnumber" },
    50: { autocomplete: "one-time-code", name: "otp" },
    60: { type: "email", name: "email" },
  };
  const source = io(nodes, attrs);
  const { text: body, refs } = await readPage({ ...source, page: 1 });
  for (const secret of ["secret-pw-123", "4111111111111111", "987654"]) {
    assert.ok(!body.includes(secret), `leaked ${secret}`);
  }
  // Their labels and the whole subtree are dropped too.
  assert.ok(!body.includes("Password"));
  assert.ok(!body.includes("Card number"));
  assert.ok(!body.includes("One-time code"));
  // The ordinary field stays, with a ref, and so does the plain text.
  assert.ok(body.includes("Please sign in and pay"));
  assert.equal(refs.length, 1);
  assert.ok(body.includes(`[${refs[0].ref}]`));
  assert.equal(refs[0].target.backendNodeId, 60);
});

test("a sensitive field's child text is dropped with it", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "textbox", { name: "CVV", backend: 20, children: [3] }),
    node(3, "StaticText", { name: "123" }),
  ];
  const { entries } = await collectEntries([{ url: "x" }], {
    axTree: async () => nodes,
    describe: async (id) => (id === 20 ? { name: "cvv" } : null),
  });
  assert.equal(text(entries), "");
  assert.deepEqual(
    entries.filter((e) => e.kind === "element"),
    [],
  );
});

test("a field whose attributes cannot be established is dropped", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2, 3] }),
    node(2, "textbox", { name: "Mystery", value: "9999", backend: 20 }),
    node(3, "StaticText", { name: "visible" }),
  ];
  const { entries } = await collectEntries([{ url: "x" }], {
    axTree: async () => nodes,
    describe: async () => null, // attributes unavailable
  });
  const body = entries
    .map((e) => (e.kind === "text" ? e.text : e.name))
    .join(" ");
  assert.ok(!body.includes("9999"));
  assert.ok(!body.includes("Mystery"));
  assert.ok(body.includes("visible"));
});

test("scanSensitive is true only for a filled card, otp or id field", async () => {
  const field = (backend, attrs, value) => ({
    nodes: [
      node(1, "RootWebArea", { children: [2] }),
      node(2, "textbox", { name: attrs.label ?? "", value, backend }),
    ],
    attrs: { [backend]: attrs },
  });
  const run = async (f) => {
    const { nodes, attrs } = f;
    return scanSensitive([{ url: "x" }], {
      axTree: async () => nodes,
      describe: async (id) => attrs[id] ?? null,
    });
  };
  assert.equal(
    await run(field(20, { autocomplete: "cc-number" }, "4111111111111111")),
    true,
  );
  assert.equal(await run(field(20, { label: "验证码" }, "123456")), true);
  assert.equal(await run(field(20, { name: "passport" }, "E1234567")), true);
  // Empty sensitive field, and a filled password, do not require a hand-off.
  assert.equal(await run(field(20, { autocomplete: "cc-number" }, "")), false);
  assert.equal(await run(field(20, { type: "password" }, "secret")), false);
  // An ordinary filled field is fine.
  assert.equal(await run(field(20, { name: "email" }, "a@b.example")), false);
});

test("a long page paginates at the limit with refs unique across pages", async () => {
  const children = [];
  const nodes = [node(1, "RootWebArea", { children })];
  let id = 2;
  // Interleave long text blocks and buttons until well past one page.
  for (let block = 0; block < 6; block += 1) {
    const textId = id++;
    children.push(textId);
    nodes.push(node(textId, "StaticText", { name: "lorem ".repeat(1000) }));
    const buttonId = id++;
    children.push(buttonId);
    nodes.push(
      node(buttonId, "button", { name: `Button ${block}`, backend: buttonId }),
    );
  }
  const { refs } = await readPage({
    frames: [{ url: "x" }],
    axTree: async () => nodes,
    describe: async () => null,
    page: 1,
  });
  const first = formatPage(
    (
      await collectEntries([{ url: "x" }], {
        axTree: async () => nodes,
        describe: async () => null,
      })
    ).entries,
    1,
  );
  const last = formatPage(
    (
      await collectEntries([{ url: "x" }], {
        axTree: async () => nodes,
        describe: async () => null,
      })
    ).entries,
    first.pages,
  );
  assert.ok(first.pages >= 2, `expected multiple pages, got ${first.pages}`);
  assert.ok(first.text.length <= MAX_PAGE_CHARS);
  assert.ok(last.text.length <= MAX_PAGE_CHARS);
  assert.equal(first.page, 1);
  assert.equal(last.page, first.pages);
  // Every ref is unique and the same across pages of one read.
  const ids = refs.map((entry) => entry.ref);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(refs.length, 6);
  // A ref from a later page is numbered after one on the first page.
  assert.ok(first.text.includes("[e1]"));
  assert.ok(last.text.includes(`[e${refs.length}]`));
  assert.ok(!last.text.includes("[e1]"));
});

test("a filled field whose attributes cannot be read forces a hand-off", async () => {
  const filled = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "textbox", { name: "Mystery", value: "9999", backend: 20 }),
  ];
  const empty = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "textbox", { name: "Mystery", backend: 20 }),
  ];
  const scan = (nodes) =>
    scanSensitive([{ url: "x" }], {
      axTree: async () => nodes,
      describe: async () => null, // attributes unavailable
    });
  // Filled but unclassifiable: we cannot prove it is a masked password, so a
  // screenshot must hand off.
  assert.equal(await scan(filled), true);
  // An empty unreadable field captures no secret, so it does not block.
  assert.equal(await scan(empty), false);
});

test("the extension's own stop marker subtree is skipped", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2, 10] }),
    node(2, "StaticText", { name: "real page text" }),
    // The injected badge host and its (shadow) contents.
    node(10, "generic", { backend: 99, children: [11, 12] }),
    node(11, "StaticText", { name: "SourceWeft is using this tab" }),
    node(12, "button", { name: "Stop", backend: 100 }),
  ];
  const { text: body, refs } = await readPage({
    frames: [{ url: "https://site.example/" }],
    axTree: async () => nodes,
    describe: async () => null,
    page: 1,
    skip: new Set([99]),
  });
  assert.ok(body.includes("real page text"));
  assert.ok(!body.includes("SourceWeft is using this tab"));
  assert.ok(!body.includes("Stop"));
  // The badge's button is not offered as a ref.
  assert.equal(refs.length, 0);
});

test("a single element's label is capped at the page limit", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "button", {
      name: "x".repeat(MAX_PAGE_CHARS * 2 + 50),
      backend: 7,
    }),
  ];
  const { entries } = await collectEntries([{ url: "x" }], {
    axTree: async () => nodes,
    describe: async () => null,
  });
  const { pages } = formatPage(entries, 1);
  for (let p = 1; p <= pages; p += 1)
    assert.ok(
      formatPage(entries, p).text.length <= MAX_PAGE_CHARS,
      `page ${p} over the limit`,
    );
  assert.ok(pages >= 3, `expected the long label to span pages, got ${pages}`);
});

test("a page beyond the last returns empty text and the real page count", async () => {
  const nodes = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "StaticText", { name: "only a little" }),
  ];
  const result = await readPage({
    frames: [{ url: "x" }],
    axTree: async () => nodes,
    describe: async () => null,
    page: 5,
  });
  assert.equal(result.pages, 1);
  assert.equal(result.page, 5);
  assert.equal(result.text, "");
});

test("cross-origin frames are read in order under the page's grant", async () => {
  const main = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "StaticText", { name: "top frame" }),
  ];
  const child = [
    node(1, "RootWebArea", { children: [2] }),
    node(2, "StaticText", { name: "child frame" }),
  ];
  const frames = [
    { url: "https://site.example/" },
    { sessionId: "s1", url: "https://embed.example/" },
  ];
  const result = await readPage({
    frames,
    axTree: async (frame) => (frame.sessionId === "s1" ? child : main),
    describe: async () => null,
    page: 1,
  });
  assert.ok(result.text.includes("top frame"));
  assert.ok(result.text.includes("child frame"));
  assert.ok(
    result.text.indexOf("top frame") < result.text.indexOf("child frame"),
  );
});
