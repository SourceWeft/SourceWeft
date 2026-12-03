import type { CaptureMessage } from "@sourceweft/contracts";

// The limits the web app enforces (`captureMessageSchema`). Repeated here
// because these modules carry no runtime imports.
const MAX_TEXT = 60_000;
const MAX_TITLE = 200;
const MAX_URL = 4096;

type Tab = { url: string; title: string };
type Unsupported = { error: "unsupported" };

function head({ title, url }: Tab, id: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  parsed.username = "";
  parsed.password = "";
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.href.length > MAX_URL
  ) {
    return null;
  }
  return {
    type: "sourceweft:capture" as const,
    version: 1 as const,
    id,
    url: parsed.href,
    title: title.trim().slice(0, MAX_TITLE),
  };
}

/** The selection when there is one, else the article the page holds. */
export function buildPageCapture(
  read: Tab & { selection: string; articleText: string },
  id: string,
): CaptureMessage | Unsupported | { error: "no_text" } {
  const base = head(read, id);
  if (!base) return { error: "unsupported" };
  const selection = read.selection.trim();
  const full = selection || read.articleText.trim();
  if (!full) return { error: "no_text" };
  const text = full.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, "");
  return {
    ...base,
    kind: selection ? "selection" : "page",
    text,
    truncated: text.length < full.length,
  };
}

export function buildScreenshotCapture(
  tab: Tab,
  image: string,
  id: string,
): CaptureMessage | Unsupported {
  const base = head(tab, id);
  return base
    ? { ...base, kind: "screenshot", image }
    : { error: "unsupported" };
}

export function buildLinkCapture(
  tab: Tab,
  id: string,
): CaptureMessage | Unsupported {
  const base = head(tab, id);
  return base ? { ...base, kind: "link" } : { error: "unsupported" };
}
