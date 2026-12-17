import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// Relative imports need real files, not data URLs.
const out = mkdtempSync(join(tmpdir(), "panel-state-"));
after(() => rmSync(out, { recursive: true, force: true }));
writeFileSync(join(out, "package.json"), '{"type":"module"}');
for (const name of [
  "panel-state",
  "mode-control",
  "control-state",
  "session",
]) {
  const source = readFileSync(
    new URL(`../lib/${name}.ts`, import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  writeFileSync(
    join(out, `${name}.js`),
    outputText.replace(/(from\s+"\.{1,2}\/[^"]+)"/g, '$1.js"'),
  );
}
const load = (name) => import(pathToFileURL(join(out, `${name}.js`)).href);

const { panelBrowserState } = await load("panel-state");
const { bindModeControl } = await load("mode-control");
const { isSignedIn } = await load("session");

const state = (input) =>
  panelBrowserState({
    chrome: true,
    paired: false,
    access: true,
    dismissed: false,
    signedIn: true,
    ...input,
  });

test("only the Chrome build has a browser bar", () => {
  for (const paired of [false, true])
    for (const access of [false, true])
      assert.equal(state({ chrome: false, paired, access }), "hidden");
});

test("an unconnected browser is offered a connection until dismissed", () => {
  for (const access of [false, true]) {
    assert.equal(state({ access }), "connect");
    assert.equal(state({ access, dismissed: true }), "hidden");
  }
});

test("the offer to connect waits for a sign-in", () => {
  assert.equal(state({ signedIn: false }), "hidden");
  // A connected browser does not depend on the panel's own session.
  assert.equal(
    state({ paired: true, access: false, signedIn: false }),
    "access",
  );
});

test("signed in means the web app's session answers with a user", async () => {
  const asked = [];
  const answering = (ok, body) => async (url, init) => {
    asked.push([url, init.credentials]);
    return { ok, json: async () => body };
  };
  const check = (fetch) => isSignedIn(fetch, "https://web.example");
  assert.equal(await check(answering(true, { user: { id: "u1" } })), true);
  assert.deepEqual(asked, [
    ["https://web.example/api/auth/get-session", "include"],
  ]);
  assert.equal(await check(answering(true, null)), false);
  assert.equal(await check(answering(false, { user: { id: "u1" } })), false);
  assert.equal(
    await check(async () => {
      throw new TypeError("offline");
    }),
    false,
  );
});

test("a connected browser shows lost access, else nothing", () => {
  // Dismissing the offer to connect says nothing about a connected browser.
  for (const dismissed of [false, true]) {
    assert.equal(state({ paired: true, access: false, dismissed }), "access");
    assert.equal(state({ paired: true, dismissed }), "hidden");
  }
});

const element = (more = {}) => {
  const listeners = {};
  return {
    hidden: false,
    ...more,
    addEventListener: (type, run) => (listeners[type] = run),
    fire: (type) => listeners[type](),
  };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("skip is written only once the warning is confirmed", async () => {
  const stored = { browserPermissionMode: "ask" };
  const local = {
    get: async (key) => ({ [key]: stored[key] }),
    set: async (items) => void Object.assign(stored, items),
    remove: async (key) => void delete stored[key],
  };
  const askRadio = element({ checked: false });
  const skipRadio = element({ checked: false });
  const confirm = element();
  const confirmButton = element();
  const cancelButton = element();
  const control = bindModeControl(
    { askRadio, skipRadio, confirm, confirmButton, cancelButton },
    { local },
  );
  const choose = async (value) => {
    askRadio.checked = value === "ask";
    skipRadio.checked = value === "skip";
    (value === "ask" ? askRadio : skipRadio).fire("change");
    await settle();
  };
  await control.refresh();
  assert.equal(askRadio.checked, true);
  assert.equal(skipRadio.checked, false);
  assert.equal(confirm.hidden, true);

  await choose("skip");
  assert.equal(confirm.hidden, false);
  assert.equal(stored.browserPermissionMode, "ask");
  await control.refresh();
  assert.equal(confirm.hidden, false);

  cancelButton.fire("click");
  await settle();
  assert.equal(askRadio.checked, true);
  assert.equal(skipRadio.checked, false);
  assert.equal(confirm.hidden, true);
  assert.equal(stored.browserPermissionMode, "ask");

  await choose("skip");
  confirmButton.fire("click");
  await settle();
  assert.equal(stored.browserPermissionMode, "skip");

  await choose("ask");
  assert.equal(stored.browserPermissionMode, "ask");
});

test("a refresh still reading storage leaves a newly opened warning", async () => {
  let answer;
  const local = {
    get: () =>
      new Promise(
        (resolve) => (answer = () => resolve({ browserPermissionMode: "ask" })),
      ),
    set: async () => {},
    remove: async () => {},
  };
  const askRadio = element({ checked: true });
  const skipRadio = element({ checked: false });
  const confirm = element({ hidden: true });
  const control = bindModeControl(
    {
      askRadio,
      skipRadio,
      confirm,
      confirmButton: element(),
      cancelButton: element(),
    },
    { local },
  );
  const refreshing = control.refresh();
  askRadio.checked = false;
  skipRadio.checked = true;
  skipRadio.fire("change");
  answer();
  await refreshing;
  assert.equal(confirm.hidden, false);
  assert.equal(skipRadio.checked, true);
});
