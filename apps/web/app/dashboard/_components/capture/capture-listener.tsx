"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  BROWSER_CONNECT,
  BROWSER_STATE,
  browserStateMessageSchema,
  CAPTURE,
  CAPTURE_HOST,
  CAPTURE_LISTEN,
  CAPTURE_REQUEST,
  CAPTURE_RESULT,
  PAGE_PIN,
  PAGE_READ,
  PAGE_READ_RESULT,
  PAGE_TITLE,
  type CaptureMessage,
  captureMessageSchema,
  type CaptureRejection,
} from "@sourceweft/contracts";
import { setBrowserHost } from "../../../../lib/browser-host";
import { setCaptureHost } from "../../../../lib/capture-host";
import { extensionParentOrigin } from "../../../../lib/extension-host";
import {
  clearPageTitle,
  receivePageReadResult,
  receivePageTitle,
  setPageReadHost,
  setPageReadKinds,
} from "../../../../lib/on-screen";
import {
  type CaptureComposer,
  getCaptureComposer,
} from "../../chat/_components/chat-canvas/composer-capture";
import { requestSaveSource } from "./save-source-dialog";

const COMPOSER_WAIT_MS = 10_000;
const COMPOSER_POLL_MS = 100;

async function waitForComposer(): Promise<CaptureComposer | null> {
  for (let waited = 0; waited < COMPOSER_WAIT_MS; waited += COMPOSER_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, COMPOSER_POLL_MS));
    const composer = getCaptureComposer();
    if (composer) return composer;
  }
  return null;
}

// Decoded here: `fetch` of a data URL is subject to the page's connect-src.
function imageFile(dataUrl: string): File {
  const [head = "", base64 = ""] = dataUrl.split(",");
  const type = head.slice("data:".length, head.indexOf(";"));
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const extension = type === "image/jpeg" ? "jpg" : "png";
  return new File([bytes], `screenshot.${extension}`, { type });
}

/**
 * Receives what the browser extension captured, and passes on the composer's
 * requests. A request names no tab or address; the extension decides. It also
 * hears whether this browser is paired for browser control, and carries the
 * page pins, page reads and their answers, and hears the title of the page
 * beside the panel (Issue #793).
 */
export function CaptureListener() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  useEffect(() => {
    const parentOrigin = extensionParentOrigin();
    if (!parentOrigin) return;
    const seen = new Set<string>();
    const post = (message: object) =>
      window.parent.postMessage(message, parentOrigin);
    const listen = (listening: boolean) =>
      post({ type: CAPTURE_LISTEN, version: 1, listening });

    const take = async (
      message: CaptureMessage,
    ): Promise<CaptureRejection | null> => {
      if (message.kind === "link") {
        const { title, url } = message;
        return requestSaveSource({ kind: "link", title, url })
          ? null
          : "no_composer";
      }
      let composer = getCaptureComposer();
      if (!composer) {
        routerRef.current.push(`/dashboard/chat?draft=${crypto.randomUUID()}`);
        composer = await waitForComposer();
      }
      if (!composer) return "no_composer";
      if (message.kind === "screenshot") {
        return composer.addImage(imageFile(message.image))
          ? null
          : "images_full";
      }
      const { kind, text, title, truncated, url } = message;
      return composer.addWebPage({ kind, text, title, truncated, url })
        ? null
        : "limit";
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== parentOrigin) {
        return;
      }
      const data = event.data as {
        type?: unknown;
        id?: unknown;
        pageRead?: unknown;
      } | null;
      if (data?.type === CAPTURE_HOST) {
        setCaptureHost((action) =>
          post({ type: CAPTURE_REQUEST, version: 1, action }),
        );
        // Only an extension that says it reads pages is sent page messages;
        // 0.2.2 announces nothing and gets nothing new.
        const pageRead = Array.isArray(data.pageRead) ? data.pageRead : null;
        setPageReadKinds(pageRead);
        setPageReadHost(
          pageRead
            ? {
                pin: (pinId) => post({ type: PAGE_PIN, version: 1, pinId }),
                read: (message) =>
                  post({ type: PAGE_READ, version: 1, ...message }),
              }
            : null,
        );
        return;
      }
      if (data?.type === PAGE_READ_RESULT) {
        receivePageReadResult(data);
        return;
      }
      if (data?.type === PAGE_TITLE) {
        receivePageTitle(data);
        return;
      }
      if (data?.type === BROWSER_STATE) {
        const parsed = browserStateMessageSchema.safeParse(data);
        if (parsed.success)
          setBrowserHost({
            state: parsed.data,
            connect: () => post({ type: BROWSER_CONNECT, version: 1 }),
          });
        return;
      }
      if (data?.type !== CAPTURE || typeof data.id !== "string") return;
      const { id } = data;
      if (seen.has(id)) return;
      seen.add(id);
      const parsed = captureMessageSchema.safeParse(data);
      const outcome = parsed.success
        ? take(parsed.data)
        : Promise.resolve<CaptureRejection>("invalid");
      void outcome
        .catch((): CaptureRejection => "invalid")
        .then((reason) =>
          post({
            type: CAPTURE_RESULT,
            version: 1,
            id,
            ...(reason ? { accepted: false, reason } : { accepted: true }),
          }),
        );
    };

    window.addEventListener("message", onMessage);
    listen(true);
    return () => {
      window.removeEventListener("message", onMessage);
      setCaptureHost(null);
      setBrowserHost(null);
      setPageReadKinds(null);
      setPageReadHost(null);
      clearPageTitle();
      listen(false);
    };
  }, []);

  return null;
}
