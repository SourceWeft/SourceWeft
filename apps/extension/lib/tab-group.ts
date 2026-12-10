import {
  type ControlledTab,
  type StorageArea,
  readControlledTabs,
  updateControlledTabs,
} from "./control-state";

/**
 * The agent's own tab group and the records of which tabs it controls (Issue
 * #810, Chrome only). A tab is controlled only if it has a record and still
 * sits in the group: dragging it out ends control, and dragging an unrecorded
 * tab in grants nothing. Mostly confirmed by the manual checklist rather than unit tests.
 */

const GROUP_TITLE = "SourceWeft";
const GROUP_KEY = "browserAgentGroup";
/** The in-page marker's host element id, so it can be removed by any frame. */
/** The longest a freshly opened tab is waited on before its address is read. */
const LOAD_LIMIT_MS = 15_000;
const BADGE_HOST_ID = "__sourceweft_stop_badge__";

export type TabInfo = { tabId: number; url: string; title: string };
export type TabGroup = ReturnType<typeof createTabGroup>;

export function createTabGroup(session: StorageArea) {
  // Tabs this code is about to close or detach, so the stop listeners do not
  // mistake the extension's own cleanup for a user stop.
  const suppressed = new Set<number>();

  async function storedGroupId(): Promise<number | null> {
    const value = (await chrome.storage.session.get(GROUP_KEY))[GROUP_KEY];
    if (typeof value !== "number") return null;
    try {
      await chrome.tabGroups.get(value);
      return value;
    } catch {
      return null;
    }
  }

  async function addToGroup(tabId: number): Promise<void> {
    const existing = await storedGroupId();
    const groupId = await chrome.tabs.group(
      existing === null
        ? { tabIds: [tabId] }
        : { tabIds: [tabId], groupId: existing },
    );
    if (existing === null) {
      await chrome.tabGroups
        .update(groupId, { title: GROUP_TITLE, color: "blue" })
        .catch(() => undefined);
      await chrome.storage.session.set({ [GROUP_KEY]: groupId });
    }
  }

  async function inGroup(tabId: number): Promise<boolean> {
    const groupId = await storedGroupId();
    if (groupId === null) return false;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    return !!tab && tab.groupId === groupId;
  }

  const forget = (tabId: number) =>
    updateControlledTabs(session, (tabs) =>
      tabs.filter((record) => record.tabId !== tabId),
    );

  async function info(tabId: number): Promise<TabInfo> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    return {
      tabId,
      url: tab?.url || tab?.pendingUrl || "",
      title: tab?.title ?? "",
    };
  }

  /** A tab just opened or moved has no address until it commits, so wait for
   * it to finish loading. Gives up after `LOAD_LIMIT_MS` or when `signal`
   * aborts, and the caller then judges whatever address the tab has. */
  function loaded(tabId: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const check = async () => {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        if (!tab || (tab.status === "complete" && tab.url)) done();
      };
      const onUpdated = (id: number) => {
        if (id === tabId) void check();
      };
      timer = setTimeout(done, LOAD_LIMIT_MS);
      signal.addEventListener("abort", done);
      chrome.tabs.onUpdated.addListener(onUpdated);
      if (signal.aborted) done();
      else void check();
    });
  }

  async function showMarker(tabId: number): Promise<void> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab?.url || !/^https?:/i.test(tab.url)) return;
    await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: false },
        files: ["stop-badge.js"],
      })
      .catch(() => undefined);
  }

  async function removeMarker(tabId: number): Promise<void> {
    await chrome.scripting
      .executeScript({
        target: { tabId },
        func: (hostId: string) => {
          document.getElementById(hostId)?.remove();
        },
        args: [BADGE_HOST_ID],
      })
      .catch(() => undefined);
  }

  return {
    /** Usable if the tab has a record for this thread (or an unclaimed
     * handed-over one) and is in the group; claims and marks it used. */
    async resolve(
      tabId: number,
      threadId: string,
    ): Promise<{ ok: true } | { ok: false }> {
      if (!(await inGroup(tabId))) return { ok: false };
      let ok = false;
      await updateControlledTabs(session, (tabs) =>
        tabs.map((record) => {
          if (record.tabId !== tabId) return record;
          if (record.threadId !== null && record.threadId !== threadId)
            return record;
          ok = true;
          return { ...record, threadId, usedAt: Date.now() };
        }),
      );
      return ok ? { ok: true } : { ok: false };
    },

    async list(threadId: string): Promise<TabInfo[]> {
      const records = await readControlledTabs(session);
      const mine = records.filter(
        (record) =>
          record.threadId === threadId ||
          (record.kind === "handoff" && record.threadId === null),
      );
      const out: TabInfo[] = [];
      for (const record of mine) {
        if (!(await inGroup(record.tabId))) continue;
        const tab = await chrome.tabs.get(record.tabId).catch(() => undefined);
        if (!tab) continue;
        out.push({
          tabId: record.tabId,
          url: tab.url ?? "",
          title: tab.title ?? "",
        });
      }
      return out;
    },

    async open(threadId: string, url: string): Promise<number> {
      const tab = await chrome.tabs.create({ url, active: false });
      const tabId = tab.id as number;
      await addToGroup(tabId);
      await updateControlledTabs(session, (tabs) => [
        ...tabs.filter((record) => record.tabId !== tabId),
        { tabId, threadId, kind: "agent", usedAt: Date.now() },
      ]);
      await showMarker(tabId);
      return tabId;
    },

    async handOff(tabId: number, threadId: string): Promise<void> {
      await updateControlledTabs(session, (tabs) =>
        tabs.map((record) =>
          record.tabId === tabId
            ? { ...record, kind: "handoff", threadId, usedAt: Date.now() }
            : record,
        ),
      );
      await removeMarker(tabId);
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (tab?.windowId !== undefined)
        await chrome.windows
          .update(tab.windowId, { focused: true })
          .catch(() => undefined);
      await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    },

    info,
    loaded,
    showMarker,
    removeMarker,

    /** Add a record for a user's own tab handed to the agent via the menu. */
    async adopt(tabId: number): Promise<void> {
      await addToGroup(tabId);
      await updateControlledTabs(session, (tabs) => [
        ...tabs.filter((record) => record.tabId !== tabId),
        { tabId, threadId: null, kind: "handoff", usedAt: Date.now() },
      ]);
      await showMarker(tabId);
    },

    /** For run-end cleanup: this thread's records. */
    async cleanupList(
      threadId: string,
    ): Promise<
      Array<{ tabId: number; kind: "agent" | "handoff"; usedAt: number }>
    > {
      const records = await readControlledTabs(session);
      return records
        .filter((record) => record.threadId === threadId)
        .map((record) => ({
          tabId: record.tabId,
          kind: record.kind === "handoff" ? "handoff" : "agent",
          usedAt: record.usedAt ?? 0,
        }));
    },

    async tabsOfThread(threadId: string): Promise<number[]> {
      const records = await readControlledTabs(session);
      return records
        .filter((record) => record.threadId === threadId)
        .map((record) => record.tabId);
    },

    /** The thread a controlled tab belongs to, or null. */
    async threadOfTab(tabId: number): Promise<string | null> {
      const record = (await readControlledTabs(session)).find(
        (entry) => entry.tabId === tabId,
      );
      return record ? record.threadId : null;
    },

    async hasRecord(tabId: number): Promise<boolean> {
      return (await readControlledTabs(session)).some(
        (record) => record.tabId === tabId,
      );
    },

    /** The controlled-tab record for a tab, or undefined. */
    async recordOf(tabId: number): Promise<ControlledTab | undefined> {
      return (await readControlledTabs(session)).find(
        (record) => record.tabId === tabId,
      );
    },

    forget,

    /** The marker's Stop on a tab: returns the chat to stop. A handed-over tab
     * no chat has claimed is let go here instead (record and marker, not the
     * tab), in one change so that no chat can claim it in between. */
    async stopFromMarker(tabId: number): Promise<string | null> {
      let threadId: string | null = null;
      let released = false;
      await updateControlledTabs(session, (tabs) =>
        tabs.filter((record) => {
          if (record.tabId !== tabId) return true;
          threadId = record.threadId;
          released = record.threadId === null;
          return !released;
        }),
      );
      if (released) await removeMarker(tabId);
      return threadId;
    },

    async closeTab(tabId: number): Promise<void> {
      suppressed.add(tabId);
      await chrome.tabs.remove(tabId).catch(() => undefined);
      await forget(tabId);
    },

    /** True once, for a close the extension itself caused. */
    claimSuppressed(tabId: number): boolean {
      return suppressed.delete(tabId);
    },

    allRecords: (): Promise<ControlledTab[]> => readControlledTabs(session),

    /** Forget every controlled-tab record and the stored agent group, so no
     * handed-over tab can be listed or claimed under a later pairing. */
    async clearAll(): Promise<void> {
      await updateControlledTabs(session, () => []);
      await chrome.storage.session.remove(GROUP_KEY);
    },
  };
}
