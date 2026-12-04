import type {
  ClaimBrowserPairingRequest,
  ClaimBrowserPairingResponse,
} from "@sourceweft/contracts/browser";

/**
 * Connects this browser to an account (PKCE): the web app confirms with the
 * signed-in user, and the code it returns is worth nothing without the verifier
 * that never leaves the extension. Nothing here logs, and no error carries a
 * code, a verifier, a token or an address.
 */
export type PairDeps = {
  webOrigin: string;
  apiOrigin: string;
  /** `chrome.identity.getRedirectURL("browser-pair")`. */
  redirectUrl: string;
  browserName: string;
  launchWebAuthFlow(url: string): Promise<string | undefined>;
  fetch(url: URL, init: RequestInit): Promise<Response>;
  saveCredential(credential: ClaimBrowserPairingResponse): Promise<void>;
};

function randomText(bytes: number) {
  const random = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...random))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** The code in the flow's final address, if it answers this very request. */
function readCode(
  result: string | undefined,
  redirectUrl: string,
  state: string,
) {
  if (!result) throw new Error("Pairing was not completed");
  const url = new URL(result);
  const expected = new URL(redirectUrl);
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.searchParams.get("state") !== state
  )
    throw new Error("Pairing answer does not match the request");
  const code = url.searchParams.get("code");
  if (!code) throw new Error("Pairing answer has no code");
  return code;
}

export async function pair(
  deps: PairDeps,
): Promise<{ id: string; userId: string }> {
  const verifier = randomText(32);
  const state = randomText(16);
  const page = new URL("/browser-pair", deps.webOrigin);
  page.search = new URLSearchParams({
    challenge: await sha256Hex(verifier),
    state,
    name: deps.browserName,
  }).toString();
  const code = readCode(
    await deps.launchWebAuthFlow(page.href),
    deps.redirectUrl,
    state,
  );

  const claim: ClaimBrowserPairingRequest = { code, verifier };
  const response = await deps.fetch(
    new URL("/v1/browser-devices/claim", deps.apiOrigin),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(claim),
    },
  );
  if (!response.ok) throw new Error("Pairing was refused");
  const { id, userId, token } =
    (await response.json()) as Partial<ClaimBrowserPairingResponse>;
  if (!id || !userId || !token) throw new Error("Pairing answer is incomplete");
  await deps.saveCredential({ id, userId, token });
  return { id, userId };
}

/** What the account's list of browsers shows, e.g. "Google Chrome (macOS)". */
export function browserName(
  agent: { brands?: { brand: string }[]; platform?: string } | undefined,
) {
  // The brand list also holds the engine and a deliberately odd filler entry.
  const brand =
    agent?.brands?.find((entry) => !/^Chromium$|Not.*Brand/i.test(entry.brand))
      ?.brand ?? "Chrome";
  return agent?.platform ? `${brand} (${agent.platform})` : brand;
}
