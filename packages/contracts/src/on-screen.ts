import { z } from "zod";

/**
 * What the extension's side panel can read back about the web page beside it
 * this turn (Issue #793). `tabs` covers reading several tabs the user picked
 * in the side panel at once; it is not a way for the agent to name a tab --
 * the user does that selection, never the request (design 5.3).
 */
export const PAGE_READ_KINDS = [
  "text",
  "screenshot",
  "pdf",
  "youtube",
  "tabs",
] as const;
export type PageReadKind = (typeof PAGE_READ_KINDS)[number];

const onScreenViewingKindSchema = z.enum([
  "artifact",
  "source",
  "workfile",
  "citation",
]);

/**
 * What the web app currently has open in preview. Only the identifier
 * travels over the wire; the server resolves it against the current user's
 * own access and fills in title, type, and (for a citation) its source and
 * location -- a client-supplied title would be unverified data pretending to
 * be fact (design 5.1).
 */
const onScreenViewingSchema = z.strictObject({
  kind: onScreenViewingKindSchema,
  id: z.string().trim().min(1).max(128),
});

/**
 * The extension's side panel, and what this version of it can read back this
 * turn. Deliberately excludes title and url: the request says only what the
 * side panel *can* read, never what page is actually open (design 5.1).
 */
const onScreenSidePanelSchema = z.strictObject({
  version: z.literal(1),
  canRead: z.array(z.enum(PAGE_READ_KINDS)),
});

/**
 * `viewing` and `sidePanel` are independent: a web-app preview and the
 * extension's side panel can each be present, absent, or both at once.
 */
export const onScreenSchema = z.strictObject({
  viewing: onScreenViewingSchema.optional(),
  sidePanel: onScreenSidePanelSchema.optional(),
});

export type OnScreen = z.infer<typeof onScreenSchema>;
export type OnScreenViewing = z.infer<typeof onScreenViewingSchema>;
export type OnScreenSidePanel = z.infer<typeof onScreenSidePanelSchema>;
