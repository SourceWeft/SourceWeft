import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";

const { launchBrowser } = createRequire(import.meta.url)(
  fileURLToPath(
    new URL(
      "../../../docker/sourceweft-sandbox/html-runtime/launch.cjs",
      import.meta.url,
    ),
  ),
) as {
  launchBrowser(
    type: { launch(options: object): Promise<unknown> },
    options: object,
  ): Promise<unknown>;
};

const crash = new Error("<process did exit: exitCode=null, signal=SIGSEGV>");

function browserFailing(...errors: Error[]) {
  const launch = mock.fn(async () => {
    const error = errors.shift();
    if (error) throw error;
    return "browser";
  });
  return { launch };
}

test("starts the browser again after a crash at startup", async (t) => {
  const log = t.mock.method(console, "error", () => undefined);
  const type = browserFailing(crash, crash);
  assert.equal(await launchBrowser(type, { headless: true }), "browser");
  assert.equal(type.launch.mock.callCount(), 3);
  assert.equal(log.mock.callCount(), 2);
});

test("gives up after three crashes", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const type = browserFailing(crash, crash, crash);
  await assert.rejects(launchBrowser(type, {}), crash);
  assert.equal(type.launch.mock.callCount(), 3);
});

test("does not retry any other launch error", async () => {
  const missing = new Error("Executable doesn't exist");
  const type = browserFailing(missing);
  await assert.rejects(launchBrowser(type, {}), missing);
  assert.equal(type.launch.mock.callCount(), 1);
});
