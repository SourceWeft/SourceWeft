import { z } from "zod";
import { redactUrlQuery } from "./redact-url";
import { CHAT_WEB_PAGE_MAX_TOTAL_CHARS } from "./stream";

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
export type CaptureHostMessage = { type: typeof CAPTURE_HOST; version: 1 };

export type CaptureRequestMessage = {
  type: typeof CAPTURE_REQUEST;
  version: 1;
  action: "read" | "screenshot";
};
