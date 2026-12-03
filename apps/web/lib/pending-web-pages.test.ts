import { afterEach, beforeEach, expect, test, vi } from "vitest";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}

let storage = memoryStorage();

beforeEach(() => {
  vi.resetModules();
  storage = memoryStorage();
  vi.stubGlobal("sessionStorage", storage);
});
afterEach(() => vi.unstubAllGlobals());

const load = () => import("./pending-web-pages");

const page = (text: string, url = "https://example.com/a") => ({
  url,
  title: "A",
  text,
  kind: "page" as const,
  truncated: false,
});

test("keys follow the message being written", async () => {
  const { webPagesKey } = await load();
  expect(webPagesKey({ workspaceId: "w" })).toBe("new:w");
  expect(webPagesKey({ workspaceId: "w", threadId: "t" })).toBe("thread:t");
  expect(
    webPagesKey({ workspaceId: "w", threadId: "t", editingMessageId: "m" }),
  ).toBe("edit:m");
});

test("a message takes three pages and no more", async () => {
  const { addPendingWebPage, getPendingWebPages } = await load();
  for (const text of ["one", "two", "three"])
    expect(addPendingWebPage("thread:t", page(text)).ok).toBe(true);
  expect(addPendingWebPage("thread:t", page("four")).ok).toBe(false);
  expect(getPendingWebPages("thread:t")).toHaveLength(3);
  expect(new Set(getPendingWebPages("thread:t").map((p) => p.id)).size).toBe(3);
});

test("the newest page is cut to the room that is left", async () => {
  const { addPendingWebPage, getPendingWebPages } = await load();
  addPendingWebPage("thread:t", page("a".repeat(59_999)));
  const added = addPendingWebPage("thread:t", page("bbbb"));
  expect(added.ok && added.page.text).toBe("b");
  expect(added.ok && added.page.truncated).toBe(true);
  expect(addPendingWebPage("thread:t", page("c")).ok).toBe(false);
  expect(getPendingWebPages("thread:t")).toHaveLength(2);
});

test("cutting never leaves half a character", async () => {
  const { addPendingWebPage } = await load();
  addPendingWebPage("thread:t", page("a".repeat(59_998)));
  const added = addPendingWebPage("thread:t", page("b😀"));
  expect(added.ok && added.page.text).toBe("b");
});

test("pages stay with the conversation they were added to", async () => {
  const { addPendingWebPage, getPendingWebPages } = await load();
  addPendingWebPage("thread:t", page("one"));
  expect(getPendingWebPages("thread:other")).toEqual([]);
  expect(getPendingWebPages("new:w")).toEqual([]);
  expect(getPendingWebPages("thread:t")).toBe(getPendingWebPages("thread:t"));
});

test("pages survive a reload of the tab", async () => {
  (await load()).addPendingWebPage("thread:t", page("one"));
  vi.resetModules();
  expect((await load()).getPendingWebPages("thread:t")[0]?.text).toBe("one");
});

test("an unreadable stored value reads as nothing", async () => {
  storage.values.set("sourceweft.pending-web-pages.v1:thread:t", "{not json");
  storage.values.set("sourceweft.pending-web-pages.v1:thread:u", '[{"id":1}]');
  const { getPendingWebPages } = await load();
  expect(getPendingWebPages("thread:t")).toEqual([]);
  expect(getPendingWebPages("thread:u")).toEqual([]);
});

test("a storage that refuses writes still keeps the pages", async () => {
  storage.setItem = () => {
    throw new Error("full");
  };
  const { addPendingWebPage, getPendingWebPages } = await load();
  expect(addPendingWebPage("thread:t", page("one")).ok).toBe(true);
  expect(getPendingWebPages("thread:t")).toHaveLength(1);
});

test("removing sent pages keeps the ones added since", async () => {
  const {
    addPendingWebPage,
    getPendingWebPages,
    removePendingWebPage,
    removeSentWebPages,
    setPendingWebPages,
  } = await load();
  const first = addPendingWebPage("thread:t", page("one"));
  addPendingWebPage("thread:t", page("two"));
  removeSentWebPages("thread:t", [first.ok ? first.page.id : ""]);
  expect(getPendingWebPages("thread:t").map((p) => p.text)).toEqual(["two"]);
  const [left] = getPendingWebPages("thread:t");
  removePendingWebPage("thread:t", left!.id);
  expect(getPendingWebPages("thread:t")).toEqual([]);
  expect(storage.values.size).toBe(0);
  setPendingWebPages("thread:t", [left!]);
  expect(getPendingWebPages("thread:t")).toEqual([left]);
});

test("another account in the same tab starts with nothing waiting", async () => {
  const store = await load();
  store.claimPendingWebPages("user-1");
  store.addPendingWebPage("new:w", page("private"));
  store.claimPendingWebPages("user-1");
  expect(store.getPendingWebPages("new:w")).toHaveLength(1);

  vi.resetModules();
  const reloaded = await load();
  reloaded.claimPendingWebPages("user-2");
  expect(reloaded.getPendingWebPages("new:w")).toEqual([]);
  expect([...storage.values.values()].join()).not.toContain("private");
});
