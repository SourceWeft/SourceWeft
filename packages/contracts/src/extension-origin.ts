/**
 * The origin of the browser extension that may frame SourceWeft, from the
 * configured extension id. `null` when none (or a malformed one) is configured,
 * so nothing extra is ever allowed to frame the app by default.
 */
export function chromeExtensionOrigin(
  extensionId: string | null | undefined,
): string | null {
  const id = extensionId?.trim().toLowerCase();
  return id && /^[a-p]{32}$/.test(id) ? `chrome-extension://${id}` : null;
}
