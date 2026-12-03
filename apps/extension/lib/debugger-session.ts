import { type Frame, readPage, scanSensitive } from "./read-page";

/**
 * The only thing that reads or drives a page: one `chrome.debugger` session per
 * controlled tab, with focus emulation and flattened auto-attach so background
 * tabs and cross-origin frames work (Issue #810, Chrome only).
 *
 * This module is wired into the actions in `browser-worker.ts`; it is not unit
 * tested, so its behaviour on a real page is confirmed by the manual checklist.
 * Nothing here logs a URL, page text or a screenshot.
 */

const PROTOCOL = "1.3";
const WHEEL_DELTA = 600;
/** The in-page marker's host element id; its subtree is kept out of a read.
 * Must match `entrypoints/stop-badge.ts` and `lib/tab-group.ts`. */
const BADGE_HOST_ID = "__sourceweft_stop_badge__";
const SCREENSHOT_MAX_EDGE = 2048;
const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const LOAD_POLL_MS = 150;
const LOAD_TIMEOUT_MS = 15_000;

type TabState = {
  /** OOPIF child sessions: sessionId -> frame URL. */
  children: Map<string, string>;
};

type AnyRecord = Record<string, unknown>;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Decoded byte length of a base64 string. */
function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

export type RefTargetLike = {
  backendNodeId: number;
  sessionId?: string;
  role: string;
  name: string;
};

export type DebuggerSession = ReturnType<typeof createDebuggerSession>;

export function createDebuggerSession() {
  const states = new Map<number, TabState>();

  const send = <T = AnyRecord>(
    tabId: number,
    method: string,
    params: AnyRecord = {},
    sessionId?: string,
  ): Promise<T> =>
    chrome.debugger.sendCommand(
      sessionId ? { tabId, sessionId } : { tabId },
      method,
      params,
    ) as Promise<T>;

  // Track OOPIF child sessions as the page attaches and detaches them.
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const state =
      source.tabId === undefined ? undefined : states.get(source.tabId);
    if (!state) return;
    const payload = (params ?? {}) as AnyRecord;
    if (method === "Target.attachedToTarget") {
      const sessionId = payload.sessionId as string;
      const info = (payload.targetInfo ?? {}) as AnyRecord;
      state.children.set(sessionId, String(info.url ?? ""));
      // Each new frame target needs its own domains enabled.
      void send(source.tabId!, "Page.enable", {}, sessionId).catch(
        () => undefined,
      );
      void send(source.tabId!, "DOM.enable", {}, sessionId).catch(
        () => undefined,
      );
      void send(source.tabId!, "Accessibility.enable", {}, sessionId).catch(
        () => undefined,
      );
      void send(
        source.tabId!,
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        sessionId,
      ).catch(() => undefined);
    } else if (method === "Target.detachedFromTarget") {
      state.children.delete(payload.sessionId as string);
    }
  });

  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) states.delete(source.tabId);
  });

  async function attach(tabId: number): Promise<void> {
    try {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (error) {
      // "Already attached" is either our own stale attachment (recover by
      // detaching first) or a foreign debugger such as DevTools (detach fails,
      // so the re-attach throws and the caller fails closed).
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      await chrome.debugger.attach({ tabId }, PROTOCOL);
      void error;
    }
    states.set(tabId, { children: new Map() });
    await send(tabId, "Page.enable");
    await send(tabId, "DOM.enable");
    await send(tabId, "Accessibility.enable");
    // Without focus emulation a background tab drops clicks and never scrolls.
    await send(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    await send(tabId, "Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  }

  async function detach(tabId: number): Promise<void> {
    states.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  async function detachAll(): Promise<void> {
    for (const tabId of [...states.keys()]) await detach(tabId);
  }

  /** The frames of one target, each resolved to its effective URL
   * (about:blank / srcdoc inherit their parent's). */
  async function framesOf(
    tabId: number,
    sessionId: string | undefined,
  ): Promise<Array<{ frameId: string; url: string }>> {
    const { frameTree } = await send<{ frameTree: AnyRecord }>(
      tabId,
      "Page.getFrameTree",
      {},
      sessionId,
    );
    const out: Array<{ frameId: string; url: string }> = [];
    const isOpaque = (url: string) =>
      !url ||
      url === "about:blank" ||
      url === "about:srcdoc" ||
      url === "srcdoc";
    const walk = (node: AnyRecord, parentUrl: string) => {
      const frame = (node.frame ?? {}) as AnyRecord;
      const raw = String(frame.url ?? "");
      const url = isOpaque(raw) ? parentUrl : raw;
      out.push({ frameId: String(frame.id ?? ""), url });
      for (const child of (node.childFrames as AnyRecord[]) ?? [])
        walk(child, url);
    };
    walk(frameTree, "");
    return out;
  }

  /** Every frame to read: the main target's frame tree (same-process iframes
   * included) and every out-of-process child session's. */
  async function readTargets(tabId: number): Promise<Frame[]> {
    const state = states.get(tabId) ?? { children: new Map() };
    const targets: Frame[] = [];
    for (const frame of await framesOf(tabId, undefined))
      targets.push({ frameId: frame.frameId, url: frame.url });
    for (const sessionId of state.children.keys())
      for (const frame of await framesOf(tabId, sessionId))
        targets.push({ sessionId, frameId: frame.frameId, url: frame.url });
    return targets;
  }

  async function axTree(tabId: number, frame: Frame) {
    const { nodes } = await send<{ nodes: unknown[] }>(
      tabId,
      "Accessibility.getFullAXTree",
      frame.frameId ? { frameId: frame.frameId } : {},
      frame.sessionId,
    );
    return (nodes ?? []) as never;
  }

  /** A field's deciding attributes, or null if they cannot be established. */
  async function describe(
    tabId: number,
    backendNodeId: number,
    sessionId?: string,
  ) {
    try {
      const { node } = await send<{ node: { attributes?: string[] } }>(
        tabId,
        "DOM.describeNode",
        { backendNodeId },
        sessionId,
      );
      const flat = node.attributes ?? [];
      const attrs: Record<string, string> = {};
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const key = flat[i];
        const value = flat[i + 1];
        if (key !== undefined && value !== undefined) attrs[key] = value;
      }
      return {
        type: attrs.type,
        autocomplete: attrs.autocomplete,
        name: attrs.name,
        id: attrs.id,
      };
    } catch {
      return null;
    }
  }

  const io = (tabId: number) => ({
    axTree: (frame: Frame) => axTree(tabId, frame),
    describe: (backendNodeId: number, sessionId?: string) =>
      describe(tabId, backendNodeId, sessionId),
  });

  /** The backend node id of the extension's own in-page marker host, if it is
   * on the top frame, so its subtree can be kept out of a read or a scan. */
  async function badgeNodes(tabId: number): Promise<Set<number>> {
    try {
      const { root } = await send<{ root: { nodeId: number } }>(
        tabId,
        "DOM.getDocument",
        { depth: 0 },
      );
      const { nodeId } = await send<{ nodeId: number }>(
        tabId,
        "DOM.querySelector",
        { nodeId: root.nodeId, selector: `#${BADGE_HOST_ID}` },
      );
      if (!nodeId) return new Set();
      const { node } = await send<{ node: { backendNodeId?: number } }>(
        tabId,
        "DOM.describeNode",
        { nodeId },
      );
      return node.backendNodeId ? new Set([node.backendNodeId]) : new Set();
    } catch {
      return new Set();
    }
  }

  async function waitForLoad(tabId: number): Promise<void> {
    const until = Date.now() + LOAD_TIMEOUT_MS;
    while (Date.now() < until) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab || tab.status === "complete") return;
      await delay(LOAD_POLL_MS);
    }
  }

  async function scrollY(tabId: number, sessionId?: string): Promise<number> {
    const { result } = await send<{ result: { value?: unknown } }>(
      tabId,
      "Runtime.evaluate",
      { expression: "window.scrollY", returnByValue: true },
      sessionId,
    );
    return Number(result?.value) || 0;
  }

  async function screenshot(tabId: number): Promise<string | null> {
    let scale = 1;
    try {
      const metrics = await send<AnyRecord>(tabId, "Page.getLayoutMetrics");
      const viewport = (metrics.cssLayoutViewport ??
        metrics.layoutViewport ??
        {}) as AnyRecord;
      const width = Number(viewport.clientWidth) || 0;
      const height = Number(viewport.clientHeight) || 0;
      const longEdge = Math.max(width, height);
      if (longEdge > SCREENSHOT_MAX_EDGE)
        scale = SCREENSHOT_MAX_EDGE / longEdge;
    } catch {
      scale = 1;
    }
    // Capture, and shrink once more if it is still over the byte ceiling. A
    // format that is not PNG is never substituted: if it cannot fit, it fails.
    for (const factor of [scale, scale * 0.6, scale * 0.35]) {
      try {
        const shot = await send<{ data: string }>(
          tabId,
          "Page.captureScreenshot",
          {
            format: "png",
            captureBeyondViewport: false,
            ...(factor < 1 ? { clip: await clip(tabId, factor) } : {}),
          },
        );
        if (shot.data && base64Bytes(shot.data) <= SCREENSHOT_MAX_BYTES)
          return shot.data;
      } catch {
        return null;
      }
    }
    return null;
  }

  async function clip(tabId: number, scale: number): Promise<AnyRecord> {
    const metrics = await send<AnyRecord>(tabId, "Page.getLayoutMetrics");
    const viewport = (metrics.cssLayoutViewport ??
      metrics.layoutViewport ??
      {}) as AnyRecord;
    return {
      x: 0,
      y: 0,
      width: Number(viewport.clientWidth) || 0,
      height: Number(viewport.clientHeight) || 0,
      scale,
    };
  }

  return {
    attach,
    detach,
    detachAll,
    readTargets,
    read: async (args: { tabId: number; page: number; frames: Frame[] }) =>
      readPage({
        frames: args.frames,
        page: args.page,
        ...io(args.tabId),
        skip: await badgeNodes(args.tabId),
      }),
    sensitive: async (tabId: number, frames: Frame[]) =>
      scanSensitive(frames, io(tabId), await badgeNodes(tabId)),

    async navigate(tabId: number, url: string): Promise<void> {
      await send(tabId, "Page.navigate", { url });
      await waitForLoad(tabId);
    },

    async historyEntry(
      tabId: number,
      direction: "back" | "forward",
    ): Promise<{ id: number; url: string } | null> {
      const history = await send<{
        currentIndex: number;
        entries: Array<{ id: number; url: string }>;
      }>(tabId, "Page.getNavigationHistory");
      const entry =
        history.entries[history.currentIndex + (direction === "back" ? -1 : 1)];
      return entry ? { id: entry.id, url: entry.url } : null;
    },

    async historyGo(tabId: number, entryId: number): Promise<void> {
      // Navigates to the exact entry whose url was just authorized, not one
      // re-derived from a history that may have changed in between.
      await send(tabId, "Page.navigateToHistoryEntry", { entryId });
      await waitForLoad(tabId);
    },

    async scrollPage(
      tabId: number,
      direction: "up" | "down",
    ): Promise<boolean> {
      const before = await scrollY(tabId);
      await send(tabId, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 100,
        y: 100,
        deltaX: 0,
        deltaY: direction === "down" ? WHEEL_DELTA : -WHEEL_DELTA,
      });
      await delay(120);
      return (await scrollY(tabId)) !== before;
    },

    async verifyRef(tabId: number, target: RefTargetLike): Promise<boolean> {
      try {
        const { object } = await send<{ object: { objectId: string } }>(
          tabId,
          "DOM.resolveNode",
          { backendNodeId: target.backendNodeId },
          target.sessionId,
        );
        const live = await send<{ result: { value?: unknown } }>(
          tabId,
          "Runtime.callFunctionOn",
          {
            objectId: object.objectId,
            returnByValue: true,
            functionDeclaration: "function(){return this.isConnected}",
          },
          target.sessionId,
        );
        const ax = await send<{ nodes: AnyRecord[] }>(
          tabId,
          "Accessibility.getPartialAXTree",
          { backendNodeId: target.backendNodeId, fetchRelatives: false },
          target.sessionId,
        );
        const node = (ax.nodes?.[0] ?? {}) as AnyRecord;
        const role = (node.role as AnyRecord)?.value;
        const name = (node.name as AnyRecord)?.value ?? "";
        return (
          !!live.result?.value && role === target.role && name === target.name
        );
      } catch {
        return false;
      }
    },

    async scrollToRef(tabId: number, target: RefTargetLike): Promise<boolean> {
      const before = await scrollY(tabId);
      await send(
        tabId,
        "DOM.scrollIntoViewIfNeeded",
        { backendNodeId: target.backendNodeId },
        target.sessionId,
      );
      await delay(80);
      return (await scrollY(tabId)) !== before;
    },

    screenshot,
  };
}
