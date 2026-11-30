import assert from "node:assert/strict";
import test from "node:test";

import {
  artifactExecutionCsp,
  inertArtifactCsp,
} from "../src/artifact-execution";
import { chromeExtensionOrigin } from "../src/extension-origin";

const ID = "abcdefghijklmnopabcdefghijklmnop";

test("an extension id becomes its origin, ignoring case and spaces", () => {
  assert.equal(
    chromeExtensionOrigin(` ${ID.toUpperCase()} `),
    `chrome-extension://${ID}`,
  );
});

test("an unset or malformed extension id allows nothing", () => {
  for (const value of [
    undefined,
    null,
    "",
    "abc",
    `${ID}x`,
    "z".repeat(32),
    `${ID} *`,
  ])
    assert.equal(chromeExtensionOrigin(value), null);
});

test("artifact frame-ancestors keeps an extension origin", () => {
  const origins = ["https://web.example/app", `chrome-extension://${ID}`];
  for (const csp of [
    artifactExecutionCsp("sandboxed-html", origins),
    inertArtifactCsp(origins),
  ])
    assert.ok(
      csp.includes(
        `frame-ancestors 'self' https://web.example chrome-extension://${ID}`,
      ),
    );
});
