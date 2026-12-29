import {
  onScreenSchema,
  type OnScreen,
  type OnScreenViewing,
  type PageReadKind,
} from "@sourceweft/contracts/on-screen";
import { isExtensionFrame } from "./extension-host";

/** The open previews' ids, and whether the one on top can be seen. */
export type OpenPreviews = {
  artifactId?: string | null;
  sourceId?: string | null;
  workfileId?: string | null;
  citationChunkId?: string | null;
  panelVisible: boolean;
};

let pageReadKinds: readonly PageReadKind[] | null = null;

/** What the extension says it can read of the page; null outside it. */
export function setPageReadKinds(kinds: readonly PageReadKind[] | null): void {
  pageReadKinds = kinds;
}

function viewingForSend(previews: OpenPreviews): OnScreenViewing | undefined {
  if (!previews.panelVisible) return undefined;
  // Dialogs first: they cover the artifact panel.
  const top = (
    [
      ["citation", previews.citationChunkId],
      ["source", previews.sourceId],
      ["workfile", previews.workfileId],
      ["artifact", previews.artifactId],
    ] as const
  ).find(([, id]) => typeof id === "string");
  if (!top) return undefined;
  // This is only a hint: an id the contract refuses would fail the message.
  const parsed = onScreenSchema.safeParse({
    viewing: { kind: top[0], id: top[1] },
  });
  return parsed.success ? parsed.data.viewing : undefined;
}

/** What the person has on screen right now; undefined when nothing is known. */
export function onScreenForSend(previews: OpenPreviews): OnScreen | undefined {
  const viewing = viewingForSend(previews);
  // An extension that announces nothing (0.2.2) can read nothing back.
  const sidePanel = isExtensionFrame()
    ? { version: 1 as const, canRead: [...(pageReadKinds ?? [])] }
    : undefined;
  return viewing || sidePanel
    ? { ...(viewing ? { viewing } : {}), ...(sidePanel ? { sidePanel } : {}) }
    : undefined;
}
