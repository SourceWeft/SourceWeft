import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  artifactExecutionCsp,
  ARTIFACT_RUNTIME_CAPABILITIES,
  htmlIframeAllow,
  runtimeGrantFromCapabilities,
} from "../src/artifact-execution";

// The sandbox QA browser applies this policy before a page is published. If it
// drifts from the policy the server finally serves, QA passes or fails a page
// differently from production. The module is plain CommonJS with no
// dependencies precisely so it can be compared here.
const policy = createRequire(import.meta.url)(
  fileURLToPath(
    new URL(
      "../../../docker/sourceweft-sandbox/html-runtime/policy.cjs",
      import.meta.url,
    ),
  ),
) as {
  RUNTIME_CAPABILITIES: string[];
  grantFromCapabilities(value: unknown): Record<string, boolean>;
  csp(grant?: Record<string, boolean>): string;
  frameAllow(grant?: Record<string, boolean>): string;
};

function subsets<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>(
    (all, item) => all.concat(all.map((subset) => [...subset, item])),
    [[]],
  );
}

test("QA knows exactly the runtime capabilities the contract defines", () => {
  assert.deepEqual(
    [...policy.RUNTIME_CAPABILITIES],
    [...ARTIFACT_RUNTIME_CAPABILITIES],
  );
});

test("QA applies byte-for-byte the CSP and frame attributes the server serves, for every combination", () => {
  for (const capabilities of subsets(ARTIFACT_RUNTIME_CAPABILITIES)) {
    const grant = runtimeGrantFromCapabilities(capabilities);
    const qa = policy.grantFromCapabilities(capabilities);
    assert.deepEqual(qa, grant, capabilities.join());
    assert.equal(
      policy.csp(qa),
      artifactExecutionCsp("sandboxed-html", [], grant),
      capabilities.join() || "strict",
    );
    assert.equal(policy.frameAllow(qa), htmlIframeAllow(grant));
  }
});

test("QA treats anything unrecognised as declaring nothing", () => {
  for (const value of [undefined, null, "runtime.compute", {}, ["network"]])
    assert.equal(
      policy.csp(policy.grantFromCapabilities(value)),
      artifactExecutionCsp("sandboxed-html"),
    );
});
