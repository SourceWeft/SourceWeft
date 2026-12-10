/** What the side panel's own browser-control bar shows (Issue #810). */
export function panelBrowserState(input: {
  /** Browser control is in the Chrome build only. */
  chrome: boolean;
  paired: boolean;
  /** Whether the all-sites permission is still held. */
  access: boolean;
  /** The user put the offer to connect away. */
  dismissed: boolean;
}): "hidden" | "connect" | "access" | "mode" {
  if (!input.chrome) return "hidden";
  if (!input.paired) return input.dismissed ? "hidden" : "connect";
  return input.access ? "mode" : "access";
}
