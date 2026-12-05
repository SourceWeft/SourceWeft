"use strict";
// The execution policy of a published HTML artifact, as the sandbox QA browser
// must apply it. It deliberately has no dependencies so a test can load it, and
// it must stay byte-for-byte equal to `artifactExecutionCsp` in
// packages/contracts/src/artifact-execution.ts: the contracts test
// `sandbox-qa-policy-parity` compares every capability combination. Without
// that parity the QA browser would pass or fail a page differently from the
// server that finally serves it.

const RUNTIME_CAPABILITIES = [
  "runtime.compute",
  "runtime.device",
  "runtime.pointer-lock",
];

/** Unknown names declare nothing, exactly like the server reading stored metadata. */
function grantFromCapabilities(capabilities) {
  const list = Array.isArray(capabilities) ? capabilities : [];
  const has = (name) => list.includes(name);
  return {
    compute: has("runtime.compute"),
    device: has("runtime.device"),
    pointerLock: has("runtime.pointer-lock"),
  };
}

function csp(grant = {}) {
  const compute = Boolean(grant.compute);
  return [
    "sandbox allow-scripts allow-forms allow-modals" +
      (grant.pointerLock ? " allow-pointer-lock" : ""),
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'unsafe-inline'" + (compute ? " 'wasm-unsafe-eval'" : ""),
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "connect-src " + (compute ? "data: blob:" : "'none'"),
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src " + (compute ? "blob:" : "'none'"),
    "frame-ancestors 'self'",
  ].join("; ");
}

/** The `allow` attribute the host puts on the embedding frame. */
function frameAllow(grant = {}) {
  return grant.device
    ? "fullscreen; autoplay; gamepad; accelerometer; gyroscope; screen-wake-lock"
    : "fullscreen";
}

module.exports = {
  RUNTIME_CAPABILITIES,
  grantFromCapabilities,
  csp,
  frameAllow,
};
