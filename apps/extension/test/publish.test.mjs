import assert from "node:assert/strict";
import { test } from "node:test";
import { publishSteps } from "../scripts/publish.mjs";

test("a release is built for production, then that version is submitted", () => {
  const [build, submit] = publishSteps("1.2.3", []);

  assert.deepEqual(build.args, ["run", "zip"]);
  assert.deepEqual(build.env, {
    VITE_WEB_BASE_URL: "https://sourceweft.com",
    VITE_API_BASE_URL: "https://api.sourceweft.com",
  });
  assert.deepEqual(submit.args, [
    "exec",
    "wxt",
    "submit",
    "--chrome-api-version",
    "v2",
    "--chrome-extension-id",
    "mbncadboebbalogplinffklifpnfglac",
    "--chrome-zip",
    ".output/sourceweftextension-1.2.3-chrome.zip",
  ]);
});

test("extra arguments go to the submission", () => {
  const [build, submit] = publishSteps("1.2.3", ["--dry-run"]);

  assert.equal(submit.args.at(-1), "--dry-run");
  assert.ok(!build.args.includes("--dry-run"));
});
