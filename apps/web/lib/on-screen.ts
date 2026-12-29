import { useSyncExternalStore } from "react";
import {
  PAGE_READ_KINDS,
  onScreenSchema,
  type CurrentPageWant,
  type OnScreen,
  type OnScreenViewing,
  type PageReadKind,
} from "@sourceweft/contracts/on-screen";
import {
  pageReadResultMessageSchema,
  pageTitleMessageSchema,
  type PageReadResultMessage,
} from "@sourceweft/contracts";
import { isExtensionFrame } from "./extension-host";

/** The open previews' ids, and whether the one on top can be seen. */
export type OpenPreviews = {
  artifactId?: string | null;
  sourceId?: string | null;
  workfileId?: string | null;
  citationChunkId?: string | null;
  panelVisible: boolean;
};

const KNOWN_KINDS: ReadonlySet<string> = new Set(PAGE_READ_KINDS);
const NO_KINDS: readonly PageReadKind[] = [];

let pageReadKinds: readonly PageReadKind[] | null = null;
const kindListeners = new Set<() => void>();

/**
 * What the extension says it can read of the page; null outside it. Kinds this
 * build does not know are dropped: the server's strict schema would refuse the
 * whole message over one of them.
 */
export function setPageReadKinds(kinds: readonly unknown[] | null): void {
  pageReadKinds = kinds
    ? [...new Set(kinds)].filter((kind): kind is PageReadKind =>
        typeof kind === "string" ? KNOWN_KINDS.has(kind) : false,
      )
    : null;
  for (const listener of kindListeners) listener();
}

/** What the side panel can read; empty outside it and in 0.2.2. */
export function getPageReadKinds(): readonly PageReadKind[] {
  return pageReadKinds ?? NO_KINDS;
}

function subscribeKinds(listener: () => void) {
  kindListeners.add(listener);
  return () => void kindListeners.delete(listener);
}

export function usePageReadKinds(): readonly PageReadKind[] {
  return useSyncExternalStore(subscribeKinds, getPageReadKinds, () => NO_KINDS);
}

// The title of the tab beside the panel, as the extension last told it; null
// when it gave none (design 5.8). Memory only, never a url.
let pageTitle: string | null = null;

/**
 * A title message from the extension. The caller has already checked it came
 * from the extension that frames this app; one that does not parse is ignored
 * and the last title stays.
 */
export function receivePageTitle(data: unknown): void {
  const parsed = pageTitleMessageSchema.safeParse(data);
  if (parsed.success) pageTitle = parsed.data.title;
}

export function getPageTitle(): string | null {
  return pageTitle;
}

/** The listener is gone: whatever it was told no longer holds. */
export function clearPageTitle(): void {
  pageTitle = null;
}

/**
 * How the app talks to an extension that reads pages (one that announced
 * `pageRead`). Set by the capture listener; never set for 0.2.2, so nothing new
 * is ever posted to it.
 */
export type PageReadHost = {
  pin: (pinId: string) => void;
  read: (message: { id: string; pinId: string; want: CurrentPageWant }) => void;
};

let pageReadHost: PageReadHost | null = null;
const waitingReads = new Map<string, (result: PageReadResultMessage) => void>();

export function setPageReadHost(host: PageReadHost | null): void {
  pageReadHost = host;
}

/** Pins the tab in front now, and returns the pin; null without a host. */
export function pinCurrentPage(): string | null {
  if (!pageReadHost) return null;
  const pinId = crypto.randomUUID();
  pageReadHost.pin(pinId);
  return pinId;
}

// The pin taken when send was pressed, by the request it went out with. A
// queued message carries the same object until it is sent.
const pinBySend = new WeakMap<OnScreen, string>();
// Runs this page instance started, and the pin each one reads. Memory only:
// after a reload nothing here is known, so nothing is read automatically.
const MAX_RUNS_SENT_HERE = 50;
const pinByRun = new Map<string, string>();

/**
 * Records that this page started `runKey`. A send brings the pin it took when
 * pressed; a resume (an answer, an approval, a page read) continues the run it
 * resumed and keeps that run's pin.
 */
export function noteRunSentHere(
  runKey: string,
  from: { onScreen?: OnScreen | null; resumedRunKey?: string | null },
): void {
  const pinId =
    (from.onScreen ? pinBySend.get(from.onScreen) : undefined) ??
    (from.resumedRunKey ? pinByRun.get(from.resumedRunKey) : undefined);
  if (!pinId) return;
  pinByRun.delete(runKey);
  pinByRun.set(runKey, pinId);
  while (pinByRun.size > MAX_RUNS_SENT_HERE) {
    const oldest = pinByRun.keys().next().value;
    if (oldest === undefined) break;
    pinByRun.delete(oldest);
  }
}

export function runsSentHere(): ReadonlySet<string> {
  return new Set(pinByRun.keys());
}

export function pinForRun(runKey: string | null | undefined) {
  return runKey ? pinByRun.get(runKey) : undefined;
}

// Requests whose page read was already started here, by tool call id.
const handledRequests = new Set<string>();

export function markPageRequestHandled(toolCallId: string): void {
  handledRequests.add(toolCallId);
}

export function pageRequestsHandled(): ReadonlySet<string> {
  return handledRequests;
}

/** How long the side panel has to answer before the card is offered. */
export const PAGE_READ_ANSWER_MS = 120_000;

/**
 * Asks the extension to read the pinned page. Resolves with its answer, or
 * null when there is no host or no answer in time.
 */
export function requestPageRead(input: {
  pinId: string;
  want: CurrentPageWant;
  timeoutMs?: number;
}): Promise<PageReadResultMessage | null> {
  const host = pageReadHost;
  if (!host) return Promise.resolve(null);
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waitingReads.delete(id);
      resolve(null);
    }, input.timeoutMs ?? PAGE_READ_ANSWER_MS);
    waitingReads.set(id, (result) => {
      clearTimeout(timer);
      waitingReads.delete(id);
      resolve(result);
    });
    host.read({ id, pinId: input.pinId, want: input.want });
  });
}

/** An answer from the extension. One for a request not waiting is ignored. */
export function receivePageReadResult(data: unknown): void {
  const parsed = pageReadResultMessageSchema.safeParse(data);
  if (!parsed.success) return;
  waitingReads.get(parsed.data.id)?.(parsed.data);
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

/**
 * What the person has on screen right now; undefined when nothing is known.
 * Call it when send is pressed: in a side panel that reads pages, it also pins
 * the tab in front, so a later read gets the page the question was asked about.
 */
export function onScreenForSend(previews: OpenPreviews): OnScreen | undefined {
  const viewing = viewingForSend(previews);
  // An extension that announces nothing (0.2.2) can read nothing back. A
  // nested frame (a sub-agent conversation inside the panel) has no channel
  // to the extension -- it can neither pin nor read -- so it says [] too.
  const sidePanel = isExtensionFrame()
    ? {
        version: 1 as const,
        canRead: [...(pageReadKinds ?? [])],
        ...(pageTitle ? { page: { title: pageTitle } } : {}),
      }
    : undefined;
  if (!viewing && !sidePanel) return undefined;
  const onScreen: OnScreen = {
    ...(viewing ? { viewing } : {}),
    ...(sidePanel ? { sidePanel } : {}),
  };
  if (sidePanel && sidePanel.canRead.length > 0) {
    const pinId = pinCurrentPage();
    if (pinId) pinBySend.set(onScreen, pinId);
  }
  return onScreen;
}

/** For tests: forget everything held in memory. */
export function resetPageReadStateForTests(): void {
  setPageReadKinds(null);
  setPageReadHost(null);
  clearPageTitle();
  pinByRun.clear();
  handledRequests.clear();
  waitingReads.clear();
}
