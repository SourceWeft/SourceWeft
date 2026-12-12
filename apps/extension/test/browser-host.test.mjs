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

const { createBrowserHost } = await load("../lib/browser-host.ts");
const { readWebMessage } = await load("../lib/delivery.ts");

/** A host over a fake browser; `posted` collects what the app was told. */
function host(start = {}) {
  const state = { paired: false, access: true, deviceId: null, ...start };
  const posted = [];
  let finish;
  const calls = { connect: 0 };
  const browser = createBrowserHost({
    readState: async () => ({ ...state }),
    connect: () => {
      calls.connect += 1;
      return new Promise((resolve, reject) => {
        finish = { resolve, reject };
      });
    },
    post: (message) => posted.push(message),
  });
  return {
    browser,
    state,
    posted,
    calls,
    finish: () => finish,
    last: () => posted.at(-1),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the app hears whether this browser is paired, and nothing secret", async () => {
  const { browser, last, state } = host();
  await browser.report();
  assert.deepEqual(last(), {
    type: "sourceweft:browser-state",
    version: 1,
    paired: false,
    deviceId: null,
    access: true,
    connecting: false,
    failed: false,
  });
  Object.assign(state, { paired: true, deviceId: "device-1" });
  await browser.report();
  assert.deepEqual(Object.keys(last()).sort(), [
    "access",
    "connecting",
    "deviceId",
    "failed",
    "paired",
    "type",
    "version",
  ]);
  assert.equal(last().deviceId, "device-1");
});

test("a request to connect runs the pairing once and reports the outcome", async () => {
  const { browser, posted, calls, finish, state, last } = host();
  const done = browser.requestConnect();
  await flush();
  // A second request while one is open starts nothing more.
  await browser.requestConnect();
  assert.equal(calls.connect, 1);
  assert.equal(posted.at(-1).connecting, true);
  Object.assign(state, { paired: true, deviceId: "device-1" });
  finish().resolve();
  await done;
  assert.deepEqual(
    { ...last(), type: undefined },
    {
      type: undefined,
      version: 1,
      paired: true,
      deviceId: "device-1",
      access: true,
      connecting: false,
      failed: false,
    },
  );
});

test("a failed pairing is reported, and a later request may try again", async () => {
  const { browser, calls, finish, last } = host();
  const first = browser.requestConnect();
  await flush();
  finish().reject(new Error("Pairing was not completed"));
  await first;
  assert.equal(last().connecting, false);
  assert.equal(last().failed, true);
  const second = browser.requestConnect();
  await flush();
  assert.equal(calls.connect, 2);
  assert.equal(last().failed, false);
  finish().resolve();
  await second;
});

test("without site access it still pairs, and asks for no access itself", async () => {
  const { browser, calls, finish, state, last } = host({ access: false });
  const done = browser.requestConnect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.connect, 1);
  Object.assign(state, { paired: true, deviceId: "device-1" });
  finish().resolve();
  await done;
  // The app tells the user to restore access from the panel bar.
  assert.equal(last().paired, true);
  assert.equal(last().access, false);
});

test("an already paired browser is only reported again", async () => {
  const { browser, calls, last } = host({ paired: true, deviceId: "device-1" });
  await browser.requestConnect();
  assert.equal(calls.connect, 0);
  assert.equal(last().paired, true);
  assert.equal(last().failed, false);
});

test("the app's request to connect is read only from the framed app", () => {
  const frame = {};
  const expected = { origin: "https://sourceweft.com", frame };
  const message = {
    origin: "https://sourceweft.com",
    source: frame,
    data: { type: "sourceweft:browser-connect", version: 1 },
  };
  assert.deepEqual(readWebMessage(message, expected), {
    type: "connect-browser",
  });
  assert.equal(
    readWebMessage({ ...message, origin: "https://evil.example" }, expected),
    null,
  );
  assert.equal(readWebMessage({ ...message, source: {} }, expected), null);
  assert.equal(
    readWebMessage(
      { ...message, data: { ...message.data, version: 2 } },
      expected,
    ),
    null,
  );
});
