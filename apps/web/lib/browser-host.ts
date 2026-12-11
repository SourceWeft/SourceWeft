"use client";

import { useSyncExternalStore } from "react";
import type { BrowserStateMessage } from "@sourceweft/contracts";

/**
 * Browser control as the extension framing the app reports it (Issue #793):
 * whether this browser is paired, and a way to ask the extension to connect
 * it. Only the Chrome build of the extension sends a state, so its absence
 * means there is no browser here to connect. Set by the capture listener.
 */
export type BrowserHost = {
  state: BrowserStateMessage;
  /** Asks the extension to run its own pairing; nothing is sent with it. */
  connect: () => void;
};

let current: BrowserHost | null = null;
const listeners = new Set<() => void>();

export function setBrowserHost(host: BrowserHost | null): void {
  current = host;
  for (const listener of listeners) listener();
}

export function getBrowserHost(): BrowserHost | null {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useBrowserHost(): BrowserHost | null {
  return useSyncExternalStore(subscribe, getBrowserHost, () => null);
}
