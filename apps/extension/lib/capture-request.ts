/** What the person asked for, from a menu or the toolbar. */
export type CaptureAction = "read" | "screenshot" | "link";

export type CaptureRequest = {
  action: CaptureAction;
  tabId: number;
  windowId: number;
  /** The tab's address when asked: a different one later is not read. */
  pageUrl: string;
  /**
   * Asked by a button in the framed app. That needs the all-sites access, and
   * the person's permission for the site, which a menu click carries itself.
   */
  fromApp?: boolean;
  linkUrl?: string;
  linkText?: string;
  at: number;
};

const FRESH_MS = 5 * 60_000;

export function isFresh(request: { at: number }, now: number): boolean {
  return now - request.at <= FRESH_MS;
}

/** `link_only` pages cannot be read here but can be saved by address. */
export function captureSupport(
  value: string,
): "ok" | "unsupported" | "link_only" {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "unsupported";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "unsupported";
  }
  if (
    url.hostname === "chromewebstore.google.com" ||
    (url.hostname === "chrome.google.com" &&
      url.pathname.startsWith("/webstore"))
  ) {
    return "unsupported";
  }
  const host = url.hostname.replace(/^(www|m)\./, "");
  const video =
    host === "youtu.be" ||
    (host === "youtube.com" && /^\/(watch|shorts\/|live\/)/.test(url.pathname));
  return video || url.pathname.toLowerCase().endsWith(".pdf")
    ? "link_only"
    : "ok";
}

/** Credentials in an address never leave the browser. */
export function sanitizeUrl(value: string): string {
  const url = new URL(value);
  url.username = "";
  url.password = "";
  return url.href;
}
