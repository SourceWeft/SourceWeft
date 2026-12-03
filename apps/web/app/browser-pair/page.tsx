import { Suspense } from "react";
import type { Metadata } from "next";

import { NO_INDEX_METADATA } from "../seo";
import { BrowserPairClient } from "./browser-pair-client";

export const metadata: Metadata = NO_INDEX_METADATA;

/**
 * Where the browser extension asks a signed-in user to connect this browser
 * (Issue #810). `proxy.ts` forbids framing it.
 */
export default function BrowserPairPage() {
  return (
    <main className="flex min-h-svh w-full items-center justify-center bg-background p-4">
      <Suspense>
        <BrowserPairClient />
      </Suspense>
    </main>
  );
}
