"use client";

import { useEffect } from "react";

import { announceReadyToExtension } from "../../lib/extension-host";

/** Tells the extension's side panel the app is running. */
export function ExtensionHostRuntime() {
  useEffect(() => {
    announceReadyToExtension();
  }, []);

  return null;
}
