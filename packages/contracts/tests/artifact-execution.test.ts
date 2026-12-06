import assert from "node:assert/strict";
import { test } from "node:test";
import {
  artifactExecutionCsp,
  htmlIframeAllow,
  htmlIframeSandbox,
  inertArtifactCsp,
  NO_RUNTIME_GRANT,
  parseRuntimeGrant,
  runtimeGrantFromCapabilities,
  serializeRuntimeGrant,
} from "../src/artifact-execution";

const STRICT = [
  "sandbox allow-scripts allow-forms allow-modals",
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "frame-ancestors 'self'",
].join("; ");

test("a page that declares nothing keeps the original strict policy byte for byte", () => {
  assert.equal(artifactExecutionCsp("sandboxed-html"), STRICT);
  assert.equal(
    artifactExecutionCsp("sandboxed-html", [], NO_RUNTIME_GRANT),
    STRICT,
  );
  assert.equal(
    htmlIframeSandbox(NO_RUNTIME_GRANT),
    "allow-scripts allow-forms allow-modals",
  );
  assert.equal(htmlIframeAllow(NO_RUNTIME_GRANT), "fullscreen");
});

test("compute opens WebAssembly, blob workers and data/blob requests only", () => {
  const csp = artifactExecutionCsp(
    "sandboxed-html",
    [],
    runtimeGrantFromCapabilities(["runtime.compute"]),
  );
  assert.match(csp, /script-src 'unsafe-inline' 'wasm-unsafe-eval'/);
  assert.match(csp, /connect-src data: blob:/);
  assert.match(csp, /worker-src blob:/);
  assert.doesNotMatch(csp, /allow-pointer-lock/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
});

test("pointer lock adds only the sandbox flag", () => {
  const grant = runtimeGrantFromCapabilities(["runtime.pointer-lock"]);
  const csp = artifactExecutionCsp("sandboxed-html", [], grant);
  assert.equal(
    csp,
    STRICT.replace(
      "allow-scripts allow-forms allow-modals",
      "allow-scripts allow-forms allow-modals allow-pointer-lock",
    ),
  );
  assert.equal(
    htmlIframeSandbox(grant),
    "allow-scripts allow-forms allow-modals allow-pointer-lock",
  );
});

test("device changes the frame permissions, never the CSP", () => {
  const grant = runtimeGrantFromCapabilities(["runtime.device"]);
  assert.equal(artifactExecutionCsp("sandboxed-html", [], grant), STRICT);
  assert.equal(
    htmlIframeAllow(grant),
    "fullscreen; autoplay; gamepad; accelerometer; gyroscope; screen-wake-lock",
  );
});

test("no combination can reach the network, eval, same-origin or camera", () => {
  const all = runtimeGrantFromCapabilities([
    "runtime.compute",
    "runtime.device",
    "runtime.pointer-lock",
  ]);
  const csp = artifactExecutionCsp("sandboxed-html", ["https://app.test"], all);
  for (const forbidden of [
    "allow-same-origin",
    "allow-popups",
    "allow-top-navigation",
    "'unsafe-eval'",
    "https:",
  ])
    assert.equal(
      csp
        .replace("frame-ancestors 'self' https://app.test", "")
        .includes(forbidden),
      false,
      forbidden,
    );
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  const allow = htmlIframeAllow(all);
  for (const forbidden of ["camera", "microphone", "geolocation", "clipboard"])
    assert.equal(allow.includes(forbidden), false, forbidden);
});

test("inert file responses ignore the grant and stay script-free", () => {
  const csp = inertArtifactCsp();
  assert.match(csp, /^sandbox; /);
  assert.match(csp, /script-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /worker-src 'none'/);
});

test("the header value is canonical and round-trips", () => {
  const grant = runtimeGrantFromCapabilities([
    "runtime.pointer-lock",
    "runtime.compute",
  ]);
  assert.equal(serializeRuntimeGrant(grant), "compute,pointer-lock");
  assert.deepEqual(parseRuntimeGrant("compute,pointer-lock"), grant);
  assert.equal(serializeRuntimeGrant(NO_RUNTIME_GRANT), "");
  assert.deepEqual(parseRuntimeGrant(""), NO_RUNTIME_GRANT);
  assert.deepEqual(parseRuntimeGrant(null), NO_RUNTIME_GRANT);
});

test("an unknown, duplicated or unordered header is rejected, never partly honoured", () => {
  for (const bad of [
    "compute,network",
    "compute,compute",
    "pointer-lock,compute",
    "COMPUTE",
    " compute",
    "compute;device",
  ])
    assert.equal(parseRuntimeGrant(bad), "invalid", bad);
});
