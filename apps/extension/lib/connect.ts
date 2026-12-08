import { reconcilePairedUser, saveCredential } from "./control-state";
import { browserName, pair } from "./pairing";
import { targets } from "./targets";

/**
 * Connect this browser to the signed-in account (Issue #810). Runs the PKCE
 * pairing through `chrome.identity` and stores the credential; switching
 * accounts drops the previous account's always-allow list and permission mode.
 * It rejects if pairing fails, and the reason never carries the flow's address.
 * Callable only from the extension's own pages (it signs in through the
 * extension's identity), never from the framed web app or a content script.
 */
export async function connectThisBrowser(): Promise<void> {
  const { webOrigin, apiOrigin } = targets(
    (import.meta as unknown as { env: Record<string, string | undefined> }).env,
  );
  const local = chrome.storage.local;
  await pair({
    webOrigin,
    apiOrigin,
    redirectUrl: chrome.identity.getRedirectURL("browser-pair"),
    browserName: browserName(
      (navigator as Navigator & { userAgentData?: object }).userAgentData,
    ),
    launchWebAuthFlow: (url) =>
      chrome.identity.launchWebAuthFlow({ url, interactive: true }),
    fetch: (url, init) => fetch(url, init),
    saveCredential: async (credential) => {
      await reconcilePairedUser(local, credential.userId);
      await saveCredential(local, credential);
    },
  });
}
