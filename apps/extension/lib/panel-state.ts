/** Which of the side panel's own browser controls shows (Issue #810). */
export function panelBrowserState(input: {
  /** Browser control is in the Chrome build only. */
  chrome: boolean;
  paired: boolean;
  /** Whether the all-sites permission is still held. */
  access: boolean;
  /** The user answered the offer to connect. */
  dismissed: boolean;
  /** Whether the framed app has a signed-in user. */
  signedIn: boolean;
}): "hidden" | "connect" | "access" | "mode" {
  if (!input.chrome) return "hidden";
  if (!input.paired)
    return input.signedIn && !input.dismissed ? "connect" : "hidden";
  return input.access ? "mode" : "access";
}
