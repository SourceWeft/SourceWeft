import {
  type ActionDeps,
  runAction,
  runEndCleanup,
  stopThreads,
} from "./actions";
import { BLOCKED_SITES } from "./blocked-sites";
import {
  CREDENTIAL_KEY,
  STATUS_KEY,
  addStoppedThread,
  allowSite,
  allowSiteOnce,
  clearCredential,
  clearThreadRun,
  clearThreadRuns,
  createStartedCalls,
  dropAllOnceSites,
  dropOnceSites,
  hasActiveRun,
  isThreadStopped,
  migrateControlState,
  noteCall,
  readCredential,
  readOnceSites,
  readPermissionMode,
  readSiteLists,
  runIdOf,
  setPermissionMode,
} from "./control-state";
import { createDebuggerSession } from "./debugger-session";
import {
  type GatewaySocket,
  connectGateway,
  keepGateway,
} from "./gateway-client";
import type { RefTarget } from "./read-page";
import {
  type SiteAccessDeps,
  checkSiteAccess,
  createSitePrompts,
  handlePromptMessage,
  loadSiteStore,
  siteDecision,
} from "./site-policy";
import { createTabGroup } from "./tab-group";
import { targets } from "./targets";

export const ALL_SITES = { origins: ["<all_urls>"] };
const ALARM = "browserGateway";

/** The stop button in the in-page marker sends this; it is kept in step with
 * the literal in `entrypoints/stop-badge.ts`, which cannot import from here. */
const BADGE_STOP_MESSAGE = "sourceweft:browser-stop";
export const CONTROL_STOP_MESSAGE = "sourceweft:control-stop";

/** Usable means this browser is paired and still holds the all-sites
 * permission. There is no on/off switch: a credential plus access is enough. */
export const isBrowserControlOn = async () =>
  (await readCredential(chrome.storage.local)) !== null &&
  (await chrome.permissions.contains(ALL_SITES));

/** Wires the site question to its window. What it returns is what
 * `checkSiteAccess` needs. */
function setUpSiteAccess(ownOrigins: string[]): SiteAccessDeps {
  const pageUrl = chrome.runtime.getURL("/permission.html");
  const prompts = createSitePrompts({
    openWindow: async (requestId) => {
      const opened = await chrome.windows.create({
        url: `${pageUrl}?request=${requestId}`,
        type: "popup",
        width: 480,
        height: 600,
        focused: true,
      });
      if (opened?.id === undefined) throw new Error("No window");
      return opened.id;
    },
    closeWindow: (windowId) => chrome.windows.remove(windowId),
    randomId: () => crypto.randomUUID(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  chrome.windows.onRemoved.addListener(prompts.windowClosed);
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const reply = handlePromptMessage(prompts, message, sender, {
      extensionId: chrome.runtime.id,
      pageUrl,
    });
    if (reply) sendResponse(reply);
  });
  const { local, session } = chrome.storage;
  return {
    prompts,
    ownOrigins,
    builtInBlocked: Object.values(BLOCKED_SITES).flat(),
    readMode: () => readPermissionMode(local),
    readSites: () => readSiteLists(local),
    readOnceSites: (threadId) => readOnceSites(session, threadId),
    allowSiteOnce: (threadId, origin) =>
      allowSiteOnce(session, threadId, origin),
    allowSite: (origin) => allowSite(local, origin),
  };
}

/** The service worker's side of browser control: holds the gateway and runs the
 * read-only actions. Call once, synchronously, so its events can wake a stopped
 * worker. Returns a hook the right-click menu uses to hand a tab over. */
export function setUpBrowserControl() {
  const { webOrigin, apiOrigin } = targets(
    (import.meta as unknown as { env: Record<string, string | undefined> }).env,
  );
  const url = new URL("/v1/browser-devices/socket", apiOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const local = chrome.storage.local;
  const session = chrome.storage.session;
  const markStarted = createStartedCalls(session);
  // One-time cleanup of pre-#810 state (drops the credential of a browser the
  // user had switched off). Every path that reads whether control is usable
  // awaits this first, so the old switch cannot leak through.
  const migrated = migrateControlState(local);

  const siteAccess = setUpSiteAccess([webOrigin, apiOrigin]);
  const debuggerSession = createDebuggerSession();
  const tabGroup = createTabGroup(session);
  // Refs and the page URL that validates them stay in memory only.
  const refStore = new Map<
    number,
    { url: string; map: Map<string, RefTarget> }
  >();

  let gateway: { close(): void; abortThread(threadId: string): void } | null =
    null;

  const actionDeps: ActionDeps = {
    isStopped: (threadId) => isThreadStopped(session, threadId),
    site: {
      check: (target, signal) => checkSiteAccess(target, signal, siteAccess),
      store: (threadId) => loadSiteStore(threadId, siteAccess),
      decide: siteDecision,
    },
    tabs: {
      resolve: async (tabId, threadId) => {
        const resolved = await tabGroup.resolve(tabId, threadId);
        // Acting on a tab shows its marker; it reappears after navigation.
        if (resolved.ok) void tabGroup.showMarker(tabId);
        return resolved;
      },
      list: (threadId) => tabGroup.list(threadId),
      open: (threadId, openUrl) => tabGroup.open(threadId, openUrl),
      handOff: (tabId, threadId) => tabGroup.handOff(tabId, threadId),
      loaded: (tabId, signal) => tabGroup.loaded(tabId, signal),
      info: (tabId) => tabGroup.info(tabId),
    },
    session: {
      attach: (tabId) => debuggerSession.attach(tabId),
      detach: (tabId) => debuggerSession.detach(tabId),
      readTargets: (tabId) => debuggerSession.readTargets(tabId),
      read: (args) => debuggerSession.read(args),
      sensitive: (tabId, frames) => debuggerSession.sensitive(tabId, frames),
      navigate: (tabId, navUrl) => debuggerSession.navigate(tabId, navUrl),
      historyEntry: (tabId, direction) =>
        debuggerSession.historyEntry(tabId, direction),
      historyGo: (tabId, entryId) => debuggerSession.historyGo(tabId, entryId),
      scrollPage: (tabId, direction) =>
        debuggerSession.scrollPage(tabId, direction),
      verifyRef: (tabId, target) => debuggerSession.verifyRef(tabId, target),
      scrollToRef: (tabId, target) =>
        debuggerSession.scrollToRef(tabId, target),
      screenshot: (tabId) => debuggerSession.screenshot(tabId),
    },
    refs: {
      remember: (tabId, data) => refStore.set(tabId, data),
      recall: (tabId) => refStore.get(tabId),
    },
    wait: (ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    stop: {
      record: (threadId) => addStoppedThread(session, threadId),
      abort: (threadId) => gateway?.abortThread(threadId),
      detachThreadTabs: async (threadId) => {
        // Control of these tabs has ended, so the marker goes away too.
        for (const tabId of await tabGroup.tabsOfThread(threadId)) {
          refStore.delete(tabId);
          await tabGroup.removeMarker(tabId);
          await debuggerSession.detach(tabId);
        }
      },
    },
    cleanup: {
      list: (threadId) => tabGroup.cleanupList(threadId),
      detach: (tabId) => {
        refStore.delete(tabId);
        return debuggerSession.detach(tabId);
      },
      removeMarker: (tabId) => tabGroup.removeMarker(tabId),
      closeTab: (tabId) => tabGroup.closeTab(tabId),
    },
  };

  const stop = (threadIds: string[]) => void stopThreads(threadIds, actionDeps);

  // Turning control off, disconnecting, or a revoked credential detaches every
  // tab and forgets all control state, so nothing survives into another
  // account: the markers, the debugger, the controlled-tab records, the agent
  // group, and the active-run records.
  async function detachEverything() {
    for (const record of await tabGroup.allRecords())
      await tabGroup.removeMarker(record.tabId);
    await debuggerSession.detachAll();
    await tabGroup.clearAll();
    await clearThreadRuns(session);
  }

  const sync = keepGateway({
    wanted: async () => {
      await migrated;
      return (await isBrowserControlOn())
        ? ((await readCredential(local))?.token ?? null)
        : null;
    },
    open: () => {
      gateway = connectGateway(
        {
          url: url.href,
          isEnabled: isBrowserControlOn,
          readCredential: () => readCredential(local),
          clearCredential: (token) => clearCredential(local, token),
          markStarted,
          createSocket: (address) =>
            new WebSocket(address) as unknown as GatewaySocket,
          onStatus: (status) => {
            void session.set({ [STATUS_KEY]: status });
          },
          // A fresh socket cannot be trusted to deliver the `run_end` that
          // would have cleared "once" grants, so clear them all on connect. The
          // gateway awaits this before handing any call to `onCall`, so the
          // drop always finishes before a call from the new connection is
          // checked.
          onConnected: () => dropAllOnceSites(session),
          setTimeout: (run, ms) => setTimeout(run, ms),
          clearTimeout: (timer) =>
            clearTimeout(timer as ReturnType<typeof setTimeout>),
          random: Math.random,
        },
        async (call, signal) => {
          // A new run for this thread (its runId differs from the last) drops
          // that thread's stale "once" grants and marks the run active, before
          // the action's own site check runs.
          await noteCall(session, call.threadId, runIdOf(call.id));
          return runAction(call, signal, actionDeps);
        },
        (threadId) => {
          // The run is over: "allow once" ends, the active run is cleared, the
          // intermediate tabs close, and the debugger detaches from its tabs.
          void dropOnceSites(session, threadId);
          void clearThreadRun(session, threadId);
          void runEndCleanup(threadId, actionDeps);
        },
      );
      return gateway;
    },
    // A stopped worker loses its reconnect timer; the alarm wakes it again.
    keepAwake: async (on) => {
      if (!on) await chrome.alarms.clear(ALARM);
      else if (!(await chrome.alarms.get(ALARM)))
        await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    },
  });
  const check = () => void sync();

  // The in-page marker and an extension page are the only trusted stop sources.
  const controlUrl = chrome.runtime.getURL("/browser-control.html");
  chrome.runtime.onMessage.addListener((message, sender) => {
    const payload = (message ?? {}) as Record<string, unknown>;
    const fromExtension = sender.id === chrome.runtime.id;
    if (!fromExtension) return;
    if (payload.type === BADGE_STOP_MESSAGE) {
      // Only a controlled tab's own top-frame content script may stop it.
      const tabId = sender.tab?.id;
      if (tabId === undefined || sender.frameId) return;
      void (async () => {
        if (!(await tabGroup.hasRecord(tabId))) return;
        const threadId = await tabGroup.threadOfTab(tabId);
        if (threadId) stop([threadId]);
      })();
      return;
    }
    const page = sender.url?.split("?")[0];
    if (page !== controlUrl) return;
    const threadId =
      typeof payload.threadId === "string" ? payload.threadId : "";
    if (!threadId) return;
    if (payload.type === CONTROL_STOP_MESSAGE) stop([threadId]);
  });

  // A user closing a controlled tab stops its thread, but only while that
  // thread has an active run; a page kept after `run_end` is just tidied away.
  // Our own cleanup closes are suppressed. The record is forgotten either way.
  chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      if (tabGroup.claimSuppressed(tabId)) return;
      if (!(await tabGroup.hasRecord(tabId))) return;
      const threadId = await tabGroup.threadOfTab(tabId);
      await tabGroup.forget(tabId);
      if (threadId && (await hasActiveRun(session, threadId))) stop([threadId]);
    })();
  });

  // Clicking "Cancel" on Chrome's debugging banner detaches with this reason.
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (reason !== "canceled_by_user" || source.tabId === undefined) return;
    void (async () => {
      const threadId = await tabGroup.threadOfTab(source.tabId as number);
      if (threadId) stop([threadId]);
    })();
  });

  // The marker reappears after a navigation finishes, but only while the thread
  // still has a live run that is not stopped: once the run ends the tab is kept
  // for the user, so it is no longer marked "SourceWeft is using this tab". A
  // handed-over tab belongs to the user now and never gets the marker back.
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status !== "complete") return;
    void (async () => {
      const record = await tabGroup.recordOf(tabId);
      if (!record || record.kind === "handoff" || !record.threadId) return;
      if (!(await hasActiveRun(session, record.threadId))) return;
      if (await isThreadStopped(session, record.threadId)) return;
      void tabGroup.showMarker(tabId);
    })();
  });

  local.onChanged.addListener((changes) => {
    // Disconnecting removes the credential; it fails closed, detaches
    // everything, and returns the permission mode to its safe default.
    const disconnected =
      changes[CREDENTIAL_KEY] && changes[CREDENTIAL_KEY].newValue === undefined;
    if (disconnected) {
      void dropAllOnceSites(session);
      void detachEverything();
      void setPermissionMode(local, "ask");
    }
    if (changes[CREDENTIAL_KEY]) check();
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) check();
  });
  chrome.runtime.onStartup.addListener(check);
  chrome.permissions.onAdded.addListener(check);
  // Access taken back in Chrome's settings makes browser control unusable, so
  // it fails closed and detaches everything, just like a disconnect.
  chrome.permissions.onRemoved.addListener(() => {
    void chrome.permissions.contains(ALL_SITES).then(async (granted) => {
      if (!granted) {
        void dropAllOnceSites(session);
        await detachEverything();
      }
      check();
    });
  });
  check();

  return {
    /** The right-click menu hands the active tab to the agent — but only while
     * browser control is on and this browser is paired. */
    handToAgent: (tabId: number) =>
      void (async () => {
        if (!(await isBrowserControlOn())) return;
        if (!(await readCredential(local))) return;
        await tabGroup.adopt(tabId);
      })(),
  };
}
