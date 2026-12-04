// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type {
  BlogAdminArticle,
  ImportBlogMarkdownResponse,
  ListBlogAdminPostsResponse,
} from "@sourceweft/contracts";

const api = vi.hoisted(() => ({
  listBlogAdminPosts: vi.fn(),
  importBlogMarkdown: vi.fn(),
}));
vi.mock("../../../../../lib/blog-admin", async (original) => ({
  ...(await original<typeof import("../../../../../lib/blog-admin")>()),
  ...api,
}));

/** The address bar: `replace` changes it and re-renders whoever reads it. */
const address = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    search: "",
    set(search: string) {
      state.search = search;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return state;
});
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/admin/blog",
    useRouter: () => router,
    useSearchParams: () => {
      const search = useSyncExternalStore(
        address.subscribe,
        () => address.search,
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

import { DEFAULT_BLOG_VIEW } from "../../../../../lib/admin-blog-query";
import { ADMIN_SEARCH_DEBOUNCE_MS } from "../../_components/admin-search-input";
import { BlogAdmin } from "./blog-admin";
import { blogArticles } from "./blog-posts.fixture";
import {
  button,
  click,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
} from "@/test/react";

let container: HTMLDivElement;
let unmount: () => Promise<void>;

beforeAll(() => {
  // Radix Select scrolls to the chosen item; jsdom has no layout.
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  address.search = "";
  router.replace.mockImplementation((url: string) =>
    address.set(url.split("?")[1] ?? ""),
  );
});

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function response(
  items: BlogAdminArticle[],
  over: Partial<ListBlogAdminPostsResponse> = {},
): ListBlogAdminPostsResponse {
  return { items, total: items.length, page: 1, pageSize: 20, ...over };
}

const imported: ImportBlogMarkdownResponse = {
  dryRun: false,
  posts: [
    {
      path: "en.md",
      articleId: "a",
      locale: "en",
      slug: "a",
      title: "A",
      created: true,
    },
    {
      path: "zh-CN.md",
      articleId: "a",
      locale: "zh-CN",
      slug: "a-zh-cn",
      title: "A",
      created: false,
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function render(search = "") {
  address.search = search;
  ({ container, unmount } = await mountWithIntl(<BlogAdmin />));
  await flush(2);
}

const views = () => api.listBlogAdminPosts.mock.calls.map(([view]) => view);
const lastView = () => views().at(-1);
const searchBox = () =>
  container.querySelector<HTMLInputElement>(
    'input[aria-label="Search articles"]',
  )!;
const accessibleName = (node: Element) =>
  (node.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
const statusTrigger = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="combobox"]')].find(
    (node) => accessibleName(node).startsWith("Status "),
  )!;

const press = (node: Element, key: string) =>
  act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

async function chooseStatus(option: string) {
  await press(statusTrigger(), "Enter");
  const item = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === option,
  )!;
  await press(item, "Enter");
  await flush(2);
}

async function wait(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush(2);
}

// jsdom's File has no text(); browsers do.
function textFile(content: string, name: string) {
  const file = new File([content], name, { type: "text/markdown" });
  Object.defineProperty(file, "text", { value: async () => content });
  return file;
}

// jsdom's File has no arrayBuffer() either.
function imageFile(bytes: number[], name: string) {
  const file = new File([new Uint8Array(bytes)], name, { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new Uint8Array(bytes).buffer,
  });
  return file;
}

async function upload(files: File[] = [textFile("x", "en.md")]) {
  const input = container.querySelector<HTMLInputElement>(
    '[data-testid="blog-import-input"]',
  )!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush(3);
}

/** An import the test finishes when it chooses. */
async function startImport() {
  const running = deferred<ImportBlogMarkdownResponse>();
  api.importBlogMarkdown.mockReturnValue(running.promise);
  await upload();
  return async () => {
    await act(async () => running.resolve(imported));
    await flush(3);
  };
}

test("lists articles with one status per language", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 45 }),
  );
  await render();

  expect(lastView()).toEqual(DEFAULT_BLOG_VIEW);
  const rows = [...container.querySelectorAll("tbody tr")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("MCP server directories compared");
  // Title and category come from the first version.
  for (const text of [
    "What is MCP?",
    "Guides",
    "en · Draft",
    "zh-CN · Published",
    "zh-TW · Draft",
  ])
    expect(rows[1]!.textContent).toContain(text);
  expect(rows[1]!.textContent).not.toContain("什么是");
  // Last imported is the newest of the versions.
  expect(rows[1]!.lastElementChild!.textContent).toContain("Nov 20, 2026");
  expect(container.textContent).toContain("1–2 of 45");
  expect(container.querySelector("thead button")).toBeNull();
  expect(button("Reset")).toBeUndefined();
});

test("each article and each language version links to the article's own page", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response(blogArticles));
  await render();
  const hrefs = [...container.querySelectorAll("tbody a")].map((node) =>
    node.getAttribute("href"),
  );
  expect(hrefs).toContain("/dashboard/admin/blog/what-is-mcp");
  expect(hrefs).toContain("/dashboard/admin/blog/what-is-mcp?locale=zh-CN");
});

test("the address drives the request", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 120, page: 2, pageSize: 50 }),
  );
  await render("q=mcp&status=draft&page=2&size=50");
  expect(lastView()).toEqual({
    page: 2,
    pageSize: 50,
    query: "mcp",
    status: "draft",
  });
  expect(searchBox().value).toBe("mcp");
  expect(statusTrigger().textContent).toContain("Draft");
});

test("typing a search asks with it, from page 1", async () => {
  vi.useFakeTimers();
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render("page=2");

  await act(async () => typeInto(searchBox(), " mcp "));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);

  expect(address.search).toBe("q=mcp");
  expect(lastView()).toEqual({ ...DEFAULT_BLOG_VIEW, query: "mcp" });
});

test("choosing a status asks with it, from page 1; reset clears it", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render("page=2");

  await chooseStatus("Hidden");
  expect(address.search).toBe("status=hidden");
  expect(lastView()).toEqual({ ...DEFAULT_BLOG_VIEW, status: "hidden" });

  await click(button("Reset"));
  await flush(2);
  expect(address.search).toBe("");
  expect(lastView()).toEqual(DEFAULT_BLOG_VIEW);
});

test("a page past the end moves to the last page", async () => {
  api.listBlogAdminPosts
    .mockResolvedValueOnce(response([], { total: 25, page: 9 }))
    .mockResolvedValue(response(blogArticles, { total: 25, page: 2 }));
  await render("page=9");
  await flush(2);

  expect(address.search).toBe("page=2");
  expect(lastView()).toMatchObject({ page: 2 });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
});

test("an empty blog says how to add the first article", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response([]));
  await render();
  expect(container.textContent).toContain("No articles yet");
  expect(container.textContent).not.toContain("No articles match");
});

test.each(["q=nothing", "status=archived"])(
  "an empty result for %s says nothing matches",
  async (search) => {
    api.listBlogAdminPosts.mockResolvedValue(response([]));
    await render(search);
    expect(container.textContent).toContain("No articles match this search.");
    expect(container.textContent).not.toContain("No articles yet");
  },
);

test("a failed load says so, and the refresh button loads the page again", async () => {
  api.listBlogAdminPosts
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(response(blogArticles, { total: 60, page: 2 }));
  await render("page=2");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );
  expect(container.querySelector("table")).toBeNull();

  await click(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reload the list"]',
    )!,
  );
  await flush(2);

  expect(views()).toHaveLength(2);
  expect(lastView()).toMatchObject({ page: 2 });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
});

test("importing files sends their text, reports the result and reloads", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response([]));
  api.importBlogMarkdown.mockResolvedValue(imported);
  await render();
  await upload([
    textFile("---\narticleId: a\n---\nBody", "en.md"),
    textFile("---\narticleId: a\n---\n正文", "zh-CN.md"),
  ]);

  expect(api.importBlogMarkdown).toHaveBeenCalledWith(
    [
      { path: "en.md", content: "---\narticleId: a\n---\nBody" },
      { path: "zh-CN.md", content: "---\narticleId: a\n---\n正文" },
    ],
    [],
  );
  expect(container.textContent).toContain(
    "Imported 2 files: 1 new, 1 updated.",
  );
  expect(views()).toEqual([DEFAULT_BLOG_VIEW, DEFAULT_BLOG_VIEW]);
});

test("importing sends image files apart from the articles, as base64", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response([]));
  api.importBlogMarkdown.mockResolvedValue(imported);
  await render();
  await upload([textFile("Body", "en.md"), imageFile([1, 2, 250], "shot.png")]);

  expect(api.importBlogMarkdown).toHaveBeenCalledWith(
    [{ path: "en.md", content: "Body" }],
    [{ path: "shot.png", contentBase64: btoa("\x01\x02\xfa") }],
  );
});

test("an image over the size limit is refused before anything is sent", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response([]));
  await render();
  const large = imageFile([1], "huge.png");
  Object.defineProperty(large, "size", { value: 4 * 1024 * 1024 + 1 });
  await upload([textFile("Body", "en.md"), large]);

  expect(api.importBlogMarkdown).not.toHaveBeenCalled();
  expect(container.textContent).toContain("huge.png");
  expect(container.textContent).toContain("This image is larger than 4 MB.");
});

test("an import goes to page 1, keeping the search and filter", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  api.importBlogMarkdown.mockResolvedValue(imported);
  await render("q=mcp&status=draft&page=3");
  api.listBlogAdminPosts.mockClear();

  await upload();

  expect(address.search).toBe("q=mcp&status=draft");
  expect(views()).toEqual([
    { ...DEFAULT_BLOG_VIEW, query: "mcp", status: "draft" },
  ]);
});

test("an import uses the view of when it finishes, not of when it started", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render("q=old&page=3");
  const finish = await startImport();
  await act(async () => address.set("q=new&status=draft&page=2"));
  await flush(2);
  api.listBlogAdminPosts.mockClear();

  await finish();

  expect(address.search).toBe("q=new&status=draft");
  expect(views()).toEqual([
    { ...DEFAULT_BLOG_VIEW, query: "new", status: "draft" },
  ]);
});

test("an import that finishes on page 1 reloads the search shown then", async () => {
  api.listBlogAdminPosts.mockResolvedValue(response(blogArticles));
  await render();
  const finish = await startImport();
  await act(async () => address.set("q=new"));
  await flush(2);
  api.listBlogAdminPosts.mockClear();

  await finish();

  expect(address.search).toBe("q=new");
  expect(views()).toEqual([{ ...DEFAULT_BLOG_VIEW, query: "new" }]);
});

test("an import does not load the view a change on its way is leaving", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render();
  const finish = await startImport();
  // The address has not caught up with the status just chosen.
  router.replace.mockImplementation(() => {});
  await chooseStatus("Draft");
  api.listBlogAdminPosts.mockClear();

  await finish();
  expect(views()).toEqual([]);

  await act(async () => address.set("status=draft"));
  await flush(2);
  expect(views()).toEqual([{ ...DEFAULT_BLOG_VIEW, status: "draft" }]);
});

test("an import drops a page change that is still on its way", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render();
  const finish = await startImport();
  router.replace.mockImplementation(() => {});
  await click(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next page"]',
    )!,
  );
  api.listBlogAdminPosts.mockClear();

  await finish();

  expect(router.replace).toHaveBeenLastCalledWith("/dashboard/admin/blog", {
    scroll: false,
  });
  expect(views()).toEqual([DEFAULT_BLOG_VIEW]);
});

test("an import that finishes after leaving the list moves nothing", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  await render("page=3");
  const finish = await startImport();
  await unmount();
  api.listBlogAdminPosts.mockClear();

  await finish();

  expect(router.replace).not.toHaveBeenCalled();
  expect(views()).toEqual([]);
});

test("a refused import lists every problem per file and does not reload", async () => {
  api.listBlogAdminPosts.mockResolvedValue(
    response(blogArticles, { total: 60 }),
  );
  api.importBlogMarkdown.mockRejectedValue({
    message: "Invalid request body",
    details: {
      problems: [
        {
          path: "bad.md",
          message: "- articleId is required\n- excerpt is required",
        },
      ],
    },
  });
  await render("page=2");
  await upload([textFile("x", "bad.md")]);

  expect(container.textContent).toContain("Nothing was imported");
  expect(container.textContent).toContain("bad.md");
  expect(container.textContent).toContain("articleId is required");
  expect(address.search).toBe("page=2");
  expect(views()).toHaveLength(1);
});
