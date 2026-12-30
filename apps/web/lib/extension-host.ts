import { publicRuntimeConfig } from "./public-runtime-config";

/**
 * The browser extension's side panel shows this web app in a frame whose top
 * document belongs to the extension. The response's `frame-ancestors` already
 * refuses every extension but the configured one, so seeing an extension
 * ancestor is enough to know the host for layout. Messages are exchanged only
 * with the configured extension itself, checked again here, so a lost or
 * looser header never lets another extension speak to the app.
 */

/** Message the app posts once, so the side panel knows it really loaded. */
export const EXTENSION_READY_MESSAGE = "sourceweft:ready";

function extensionOrigins(win: Window) {
  const ancestors = win.location.ancestorOrigins;
  return ancestors
    ? Array.from(ancestors).filter((origin) =>
        origin.startsWith("chrome-extension://"),
      )
    : [];
}

export function isExtensionFrame(
  win: Window | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  return Boolean(win && extensionOrigins(win).length > 0);
}

/**
 * The extension that frames this document directly, when it is the configured
 * one: the only party the app exchanges messages with. A frame nested deeper,
 * another extension, or no configured extension at all has none.
 */
export function extensionParentOrigin(
  win: Window = window,
  configured: string | null = publicRuntimeConfig().extensionOrigin ?? null,
): string | null {
  const origin = win.location.ancestorOrigins?.[0];
  return configured && origin === configured ? origin : null;
}

/** Tells the side panel the app is up. Only its direct child frame speaks. */
export function announceReadyToExtension(
  win: Window = window,
  configured?: string | null,
) {
  const parentOrigin =
    configured === undefined
      ? extensionParentOrigin(win)
      : extensionParentOrigin(win, configured);
  if (!parentOrigin) {
    return;
  }
  win.parent.postMessage(
    { type: EXTENSION_READY_MESSAGE, version: 1 },
    parentOrigin,
  );
}

/**
 * Goes to a page that refuses to be framed (a provider's consent screen): in a
 * new tab from the side panel, in this window everywhere else.
 */
export function leaveForExternalPage(url: string) {
  if (isExtensionFrame()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  window.location.assign(url);
}

/**
 * `SameSite` for a cookie that page scripts write. In the side panel the app is
 * a cross-site frame, where scripts can neither set nor read a `Lax` cookie.
 */
export function scriptCookieSameSite(): string {
  return isExtensionFrame() ? "samesite=none; secure" : "samesite=lax";
}
