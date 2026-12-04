"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether the extension framing the app takes capture requests, and how to send
 * one. Set by the capture listener; the composer's buttons read it.
 */
export type RequestCapture = (action: "read" | "screenshot") => void;

let current: RequestCapture | null = null;
const listeners = new Set<() => void>();

export function setCaptureHost(request: RequestCapture | null): void {
  current = request;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useCaptureHost(): RequestCapture | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
