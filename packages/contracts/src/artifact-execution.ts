/** Policy names are selected by registered format handlers, never by HTML. */
export type ArtifactExecutionPolicy = "sandboxed-html";

export const ARTIFACT_EXECUTION_POLICY_HEADER =
  "X-SourceWeft-Artifact-Execution";
/**
 * The runtime relaxations of one stored version, e.g. `compute,pointer-lock`.
 * Absent or empty means the strict policy. The backend derives it from the
 * validated, immutable version metadata and never from the served bytes.
 */
export const ARTIFACT_RUNTIME_HEADER = "X-SourceWeft-Artifact-Runtime";
export const HTML_IFRAME_SANDBOX = "allow-scripts allow-forms allow-modals";

/**
 * What a page may ask for beyond the strict policy. Every entry only widens
 * local computation or local input; none of them can reach the network, run
 * `eval`, share an origin or use the camera, microphone or location.
 *
 * - `compute`: WebAssembly, blob Workers and `data:`/`blob:` requests.
 * - `device`: autoplay, gamepad, motion sensors and a screen wake lock for the
 *   embedding frame. The CSP is unchanged.
 * - `pointer-lock`: the sandbox flag that lets a game capture the mouse.
 */
export const ARTIFACT_RUNTIME_CAPABILITIES = [
  "runtime.compute",
  "runtime.device",
  "runtime.pointer-lock",
] as const;
export type ArtifactRuntimeCapability =
  (typeof ARTIFACT_RUNTIME_CAPABILITIES)[number];

export type ArtifactRuntimeGrant = {
  readonly compute: boolean;
  readonly device: boolean;
  readonly pointerLock: boolean;
};

export const NO_RUNTIME_GRANT: ArtifactRuntimeGrant = Object.freeze({
  compute: false,
  device: false,
  pointerLock: false,
});

/** Header tokens in the only order they are ever written. */
const GRANT_TOKENS = ["compute", "device", "pointer-lock"] as const;

export function runtimeGrantFromCapabilities(
  capabilities: readonly string[],
): ArtifactRuntimeGrant {
  const has = (name: ArtifactRuntimeCapability) => capabilities.includes(name);
  return {
    compute: has("runtime.compute"),
    device: has("runtime.device"),
    pointerLock: has("runtime.pointer-lock"),
  };
}

export function serializeRuntimeGrant(grant: ArtifactRuntimeGrant): string {
  return [
    grant.compute && "compute",
    grant.device && "device",
    grant.pointerLock && "pointer-lock",
  ]
    .filter(Boolean)
    .join(",");
}

/**
 * Strict inverse of {@link serializeRuntimeGrant}. A missing or empty header is
 * the strict policy; anything that is not exactly what the backend writes is
 * `"invalid"`, so a corrupted header is refused instead of partly honoured.
 */
export function parseRuntimeGrant(
  header: string | null | undefined,
): ArtifactRuntimeGrant | "invalid" {
  if (header === null || header === undefined || header === "")
    return NO_RUNTIME_GRANT;
  const tokens = header.split(",");
  let last = -1;
  for (const token of tokens) {
    const index = (GRANT_TOKENS as readonly string[]).indexOf(token);
    if (index <= last) return "invalid";
    last = index;
  }
  return {
    compute: tokens.includes("compute"),
    device: tokens.includes("device"),
    pointerLock: tokens.includes("pointer-lock"),
  };
}

export function htmlIframeSandbox(
  grant: ArtifactRuntimeGrant = NO_RUNTIME_GRANT,
): string {
  return grant.pointerLock
    ? `${HTML_IFRAME_SANDBOX} allow-pointer-lock`
    : HTML_IFRAME_SANDBOX;
}

/** The `allow` attribute of the embedding iframe. */
export function htmlIframeAllow(
  grant: ArtifactRuntimeGrant = NO_RUNTIME_GRANT,
): string {
  return grant.device
    ? "fullscreen; autoplay; gamepad; accelerometer; gyroscope; screen-wake-lock"
    : "fullscreen";
}

export function artifactExecutionCsp(
  policy: ArtifactExecutionPolicy,
  frameOrigins: readonly string[] = [],
  grant: ArtifactRuntimeGrant = NO_RUNTIME_GRANT,
): string {
  if (policy !== "sandboxed-html")
    throw new Error("Unknown artifact execution policy");
  // `URL.origin` is the string "null" for an extension URL.
  const origins = frameOrigins.map((value) => {
    const url = new URL(value);
    return url.protocol === "chrome-extension:"
      ? `${url.protocol}//${url.host}`
      : url.origin;
  });
  return [
    `sandbox ${htmlIframeSandbox(grant)}`,
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    `script-src 'unsafe-inline'${grant.compute ? " 'wasm-unsafe-eval'" : ""}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    `connect-src ${grant.compute ? "data: blob:" : "'none'"}`,
    "form-action 'none'",
    "frame-src 'none'",
    `worker-src ${grant.compute ? "blob:" : "'none'"}`,
    `frame-ancestors 'self'${origins.length ? ` ${origins.join(" ")}` : ""}`,
  ].join("; ");
}

/** Inert file responses must remain safe even when opened outside an iframe. */
export function inertArtifactCsp(frameOrigins: readonly string[] = []): string {
  return artifactExecutionCsp("sandboxed-html", frameOrigins)
    .replace(`sandbox ${HTML_IFRAME_SANDBOX}`, "sandbox")
    .replace("script-src 'unsafe-inline'", "script-src 'none'");
}
