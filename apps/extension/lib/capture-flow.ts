import type { CaptureMessage } from "@sourceweft/contracts";
import type {
  buildLinkCapture,
  buildPageCapture,
  buildScreenshotCapture,
} from "./capture-message";
import type {
  CaptureRequest,
  captureSupport,
  isFresh,
} from "./capture-request";

/** A 10 MB image as a base64 data URL: what the app accepts. */
export const MAX_IMAGE_CHARS = Math.ceil((10 * 1024 * 1024) / 3) * 4;

export type CaptureError =
  | "stale"
  | "declined"
  | "no_access"
  | "page_changed"
  | "unsupported"
  | "link_only"
  | "no_text"
  | "too_large"
  | "failed";

export type CaptureDeps = {
  rules: {
    isFresh: typeof isFresh;
    captureSupport: typeof captureSupport;
    buildPageCapture: typeof buildPageCapture;
    buildScreenshotCapture: typeof buildScreenshotCapture;
    buildLinkCapture: typeof buildLinkCapture;
  };
  now: () => number;
  newId: () => string;
  hasConsent: () => Promise<boolean>;
  /** Whether the person already allowed the app's buttons to read a site. */
  siteApproved: (origin: string) => Promise<boolean>;
  /** Asks in the extension's own interface, and remembers a yes. */
  askSite: (origin: string) => Promise<boolean>;
  askConsent: () => Promise<boolean>;
  /** `url` is absent when the extension has no access to the tab. */
  tab: (
    tabId: number,
  ) => Promise<{ url?: string; title?: string; active: boolean }>;
  read: (tabId: number) => Promise<{
    url: string;
    title: string;
    selection: string;
    articleText: string;
  }>;
  screenshot: (windowId: number, format: "png" | "jpeg") => Promise<string>;
  /** Notes any navigation or tab switch until stopped. */
  watch: (tabId: number) => { moved: () => boolean; stop: () => void };
};

type Result = { message: CaptureMessage } | { error: CaptureError };

const withoutHash = (url: string) => url.split("#")[0];

const wrap = (
  built: CaptureMessage | { error: "unsupported" | "no_text" },
): Result => ("error" in built ? built : { message: built });

/** One request, from consent to the message for the app. */
export async function runCapture(
  request: CaptureRequest,
  deps: CaptureDeps,
): Promise<Result> {
  const { rules } = deps;
  if (!rules.isFresh(request, deps.now())) return { error: "stale" };
  if (!(await deps.hasConsent()) && !(await deps.askConsent())) {
    return { error: "declined" };
  }
  if (request.action === "link") {
    return wrap(
      rules.buildLinkCapture(
        { url: request.linkUrl ?? "", title: request.linkText ?? "" },
        deps.newId(),
      ),
    );
  }
  try {
    // The page must still be the one the person asked about.
    const check = async (): Promise<
      | { url: string; title: string }
      | { error: "no_access" | "page_changed" | "unsupported" }
    > => {
      const tab = await deps.tab(request.tabId);
      // With all-sites access, only a restricted page still hides its address.
      if (!tab.url) {
        return { error: request.fromApp ? "unsupported" : "no_access" };
      }
      if (!tab.active || tab.url !== request.pageUrl) {
        return { error: "page_changed" };
      }
      return { url: tab.url, title: tab.title ?? "" };
    };
    let tab = await check();
    if ("error" in tab) return tab;
    const support = rules.captureSupport(tab.url);
    if (support === "unsupported") return { error: "unsupported" };

    if (request.action === "read" && support === "link_only") {
      return { error: "link_only" };
    }
    if (request.fromApp) {
      const { origin } = new URL(tab.url);
      if (!(await deps.siteApproved(origin))) {
        if (!(await deps.askSite(origin))) return { error: "declined" };
        // The question may have stayed open while the tab moved on.
        tab = await check();
        if ("error" in tab) return tab;
      }
    }

    if (request.action === "read") {
      const read = await deps.read(request.tabId);
      // The script says where it ran: the tab may have moved after the check.
      if (withoutHash(read.url) !== withoutHash(tab.url)) {
        return { error: "page_changed" };
      }
      return wrap(rules.buildPageCapture(read, deps.newId()));
    }

    // Only the visible tab can be captured. Comparing addresses afterwards
    // would miss a trip away and back, so any movement discards the image.
    const watch = deps.watch(request.tabId);
    let image: string;
    try {
      image = await deps.screenshot(request.windowId, "png");
      if (image.length > MAX_IMAGE_CHARS) {
        image = await deps.screenshot(request.windowId, "jpeg");
      }
    } finally {
      watch.stop();
    }
    if (watch.moved()) return { error: "page_changed" };
    const after = await check();
    if ("error" in after) return after;
    if (image.length > MAX_IMAGE_CHARS) return { error: "too_large" };
    return wrap(rules.buildScreenshotCapture(tab, image, deps.newId()));
  } catch {
    return { error: "failed" };
  }
}
