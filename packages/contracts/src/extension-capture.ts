import { z } from "zod";
import { redactUrlQuery } from "./redact-url";
import { CHAT_WEB_PAGE_MAX_TOTAL_CHARS } from "./stream";
import {
  CURRENT_PAGE_WANT_KINDS,
  ON_SCREEN_PAGE_TITLE_MAX_CHARS,
  PAGE_READ_FAILURE_STATUSES,
  type PageReadKind,
} from "./on-screen";

/**
 * Messages between the browser extension's side panel and the web app it
 * frames. The app may ask for the active tab to be read or captured, but names
 * neither a tab nor an address: the extension reads only sites the person has
 * allowed in the extension's own interface, and only content comes back.
 */
export const CAPTURE_LISTEN = "sourceweft:capture-listen";
export const CAPTURE = "sourceweft:capture";
export const CAPTURE_RESULT = "sourceweft:capture-result";
export const CAPTURE_HOST = "sourceweft:capture-host";
export const CAPTURE_REQUEST = "sourceweft:capture-request";

/** A 10 MB image as a base64 data URL. */
const MAX_IMAGE_DATA_URL_CHARS = 14_000_000;

const head = {
  type: z.literal(CAPTURE),
  version: z.literal(1),
  id: z.string().min(1).max(100),
  url: z
    .string()
    .max(4096)
    .refine((value) => redactUrlQuery(value) !== "", "Only http(s) URLs"),
  title: z.string().max(200),
};

export const captureMessageSchema = z.union([
  z.strictObject({
    ...head,
    kind: z.enum(["page", "selection"]),
    text: z.string().min(1).max(CHAT_WEB_PAGE_MAX_TOTAL_CHARS),
    truncated: z.boolean(),
  }),
  z.strictObject({
    ...head,
    kind: z.literal("screenshot"),
    image: z
      .string()
      .max(MAX_IMAGE_DATA_URL_CHARS)
      .regex(/^data:image\/(png|jpeg);base64,/),
  }),
  z.strictObject({ ...head, kind: z.literal("link") }),
]);

export type CaptureMessage = z.infer<typeof captureMessageSchema>;

export type CaptureRejection =
  "limit" | "images_full" | "no_composer" | "invalid";

export type CaptureResultMessage = {
  type: typeof CAPTURE_RESULT;
  version: 1;
  id: string;
} & ({ accepted: true } | { accepted: false; reason: CaptureRejection });

export type CaptureListenMessage = {
  type: typeof CAPTURE_LISTEN;
  version: 1;
  listening: boolean;
};

/** The extension saying it takes capture requests. */
export type CaptureHostMessage = {
  type: typeof CAPTURE_HOST;
  version: 1;
  /**
   * The read kinds this extension version can actually perform for
   * `read_current_page` (#793 PR 2). This PR's value is always `["text"]`;
   * absent on an extension too old to read the panel's page at all.
   */
  pageRead?: PageReadKind[];
};

export type CaptureRequestMessage = {
  type: typeof CAPTURE_REQUEST;
  version: 1;
  action: "read" | "screenshot";
};

/**
 * Browser control in the side panel (Issue #793). The extension tells the app
 * whether this browser is paired; the app may only ask it to start connecting.
 * Pairing itself runs in the extension, with Chrome's and the account's own
 * confirmations, and no credential ever reaches the app.
 */
export const BROWSER_STATE = "sourceweft:browser-state";
export const BROWSER_CONNECT = "sourceweft:browser-connect";


const browserStateHead = {
  type: z.literal(BROWSER_STATE),
  version: z.literal(1),
  /** Whether the extension still holds all-sites access; without it a paired
   * browser cannot act until access is restored from the panel bar. */
  access: z.boolean(),
  connecting: z.boolean(),
  /** The last request to connect did not finish. */
  failed: z.boolean(),
};

export const browserStateMessageSchema = z.union([
  z.strictObject({
    ...browserStateHead,
    paired: z.literal(true),
    /** The paired device, as the account's browser list names it. */
    deviceId: z.string().min(1).max(100),
  }),
  z.strictObject({
    ...browserStateHead,
    paired: z.literal(false),
    deviceId: z.null(),
  }),
]);

export type BrowserStateMessage = z.infer<typeof browserStateMessageSchema>;

export type BrowserConnectMessage = {
  type: typeof BROWSER_CONNECT;
  version: 1;
};

/**
 * Reading the page beside the panel that a question was asked about (#793 PR
 * 2). The web app pins the tab that was frontmost when the person pressed
 * send, then -- only if the agent actually calls `read_current_page` -- tells
 * the extension to read that pinned tab. Neither message carries a url or
 * title: the same boundary `read_current_page`'s own tool input keeps (see
 * `readCurrentPageInputSchema` in `@sourceweft/on-screen-context`).
 */
export const PAGE_PIN = "sourceweft:page-pin";
export const PAGE_READ = "sourceweft:page-read";
export const PAGE_READ_RESULT = "sourceweft:page-read-result";

/** Sent the moment the person presses send, before any agent turn exists. */
export const pagePinMessageSchema = z.strictObject({
  type: z.literal(PAGE_PIN),
  version: z.literal(1),
  pinId: z.string().min(1).max(100),
});
export type PagePinMessage = z.infer<typeof pagePinMessageSchema>;

/** Asks the extension to read the tab pinned under `pinId`. */
export const pageReadMessageSchema = z.strictObject({
  type: z.literal(PAGE_READ),
  version: z.literal(1),
  id: z.string().min(1).max(100),
  pinId: z.string().min(1).max(100),
  want: z.enum(CURRENT_PAGE_WANT_KINDS),
});
export type PageReadMessage = z.infer<typeof pageReadMessageSchema>;

/**
 * The title of the tab in front beside the side panel, or null when there is
 * none the agent may be told (design 5.8). The extension sends it whenever it
 * changes -- tab switch, navigation, a new title, or a change to consent, site
 * access or the block list -- and the web app sends the latest one with the
 * next question as `onScreen.sidePanel.page`. Never a url.
 */
export const PAGE_TITLE = "sourceweft:page-title";

export const pageTitleMessageSchema = z.strictObject({
  type: z.literal(PAGE_TITLE),
  version: z.literal(1),
  title: z.string().min(1).max(ON_SCREEN_PAGE_TITLE_MAX_CHARS).nullable(),
});
export type PageTitleMessage = z.infer<typeof pageTitleMessageSchema>;

/**
 * `kind` matches the same two values `captureMessageSchema` already uses for a
 * text capture (`"page" | "selection"`) -- Task 6's upload endpoint and
 * `formatPageResult` (`@sourceweft/on-screen-context`) both key off it.
 */
const pageReadResultPageSchema = z.strictObject({
  url: z.string().max(4096),
  title: z.string().max(200),
  text: z.string().max(CHAT_WEB_PAGE_MAX_TOTAL_CHARS),
  kind: z.enum(["page", "selection"]),
  truncated: z.boolean(),
});

const pageReadResultHead = {
  type: z.literal(PAGE_READ_RESULT),
  version: z.literal(1),
  id: z.string().min(1).max(100),
};

/**
 * `pages` is required, and 1-3 entries, only on the `"ok"` branch -- a
 * `declined`/`blocked`/other failure result carries no `pages` field at all,
 * not an empty or absent-but-allowed one.
 */
export const pageReadResultMessageSchema = z.union([
  z.strictObject({
    ...pageReadResultHead,
    status: z.literal("ok"),
    pages: z.array(pageReadResultPageSchema).min(1).max(3),
  }),
  z.strictObject({
    ...pageReadResultHead,
    status: z.enum(PAGE_READ_FAILURE_STATUSES),
  }),
]);
export type PageReadResultMessage = z.infer<typeof pageReadResultMessageSchema>;

/**
 * The web app's upload of what the extension read for a waiting
 * `read_current_page` call (#793 PR 2):
 * `POST /v1/workspaces/:workspaceId/threads/:threadId/on-screen-captures`,
 * answered with `{ captureId }`. The pages are exactly an `"ok"`
 * `page-read-result`'s, so the app forwards them unchanged; the resume that
 * follows carries only the returned `captureId`, never the text.
 */
export const currentPageCaptureUploadSchema = z.strictObject({
  toolCallId: z.string().min(1).max(200),
  pages: z.array(pageReadResultPageSchema).min(1).max(3),
});
export type CurrentPageCaptureUpload = z.infer<
  typeof currentPageCaptureUploadSchema
>;
export type CurrentPageCaptureUploadResponse = { captureId: string };
