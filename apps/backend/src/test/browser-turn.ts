import type { BrowserTurn } from "../modules/browser/turn";

/**
 * A turn's browser facts for assembly tests. The default is what a chat that
 * never selected or used a browser, and may not use one, resolves to: nothing
 * bound, no outward gate, not eligible. Production resolves it once per turn
 * with `resolveBrowserTurnForPreparedTurn`.
 */
export function createBrowserTurn(
  overrides: Partial<BrowserTurn> = {},
): BrowserTurn {
  return {
    boundDeviceId: null,
    isBrowserTurn: false,
    eligible: false,
    ...overrides,
  };
}
