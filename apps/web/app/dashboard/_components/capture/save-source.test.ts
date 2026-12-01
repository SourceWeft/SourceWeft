import { beforeEach, expect, test, vi } from "vitest";
import { HttpClientError } from "@sourceweft/sdk";
import { isSavableLink, saveCapturedSource } from "./save-source";

const client = vi.hoisted(() => ({
  createSource: vi.fn(),
  indexSource: vi.fn(),
  createUrlSource: vi.fn(),
}));
vi.mock("../../../../lib/sdk", () => ({ contentClient: client }));
vi.mock("../../../../lib/analytics-events", () => ({
  trackSourceAdded: vi.fn(),
}));

const httpError = (status: number, code: string) =>
  new HttpClientError({ message: code, status, statusText: "", code });

const text = {
  kind: "text" as const,
  title: " A page ",
  url: "https://example.com/a?x=1",
  text: "body",
};

beforeEach(() => {
  vi.resetAllMocks();
  client.createSource.mockResolvedValue({ source: { id: "s1" } });
  client.indexSource.mockResolvedValue({});
  client.createUrlSource.mockResolvedValue({ source: { id: "u1" } });
});

test("a page becomes a source that names its address, then is indexed", async () => {
  expect(await saveCapturedSource("w", text)).toEqual({
    ok: true,
    sourceId: "s1",
  });
  expect(client.createSource).toHaveBeenCalledWith("w", {
    title: "A page",
    contentText: "Source: https://example.com/a?x=1\n\nbody",
  });
  expect(client.indexSource).toHaveBeenCalledWith("w", "s1", {});
});

test("a failed index is retried on the same source, never created twice", async () => {
  client.indexSource.mockRejectedValueOnce(
    httpError(402, "PAGES_LIMIT_EXCEEDED"),
  );
  const failed = await saveCapturedSource("w", text);
  expect(failed).toEqual({
    ok: false,
    code: "PAGES_LIMIT_EXCEEDED",
    sourceId: "s1",
  });
  expect(await saveCapturedSource("w", text, { sourceId: "s1" })).toEqual({
    ok: true,
    sourceId: "s1",
  });
  expect(client.createSource).toHaveBeenCalledTimes(1);
});

test("a refused write reports why and creates nothing to retry", async () => {
  client.createSource.mockRejectedValue(
    httpError(403, "WORKSPACE_ROLE_REQUIRED"),
  );
  expect(await saveCapturedSource("w", text)).toEqual({
    ok: false,
    code: "WORKSPACE_ROLE_REQUIRED",
  });
});

test("a link is saved by its address", async () => {
  expect(
    await saveCapturedSource("w", {
      kind: "link",
      title: "",
      url: "https://example.com/doc.pdf",
    }),
  ).toEqual({ ok: true, sourceId: "u1" });
  expect(client.createUrlSource).toHaveBeenCalledWith("w", {
    url: "https://example.com/doc.pdf",
    title: undefined,
  });
});

test("an address the server cannot fetch is refused before any request", async () => {
  for (const url of [
    "file:///etc/passwd",
    "https://user:pw@example.com/",
    "http://localhost:3000/",
    "http://printer.local/",
    "http://intranet/",
    "http://127.0.0.1/",
    "http://10.1.2.3/",
    "http://192.168.0.1/",
    "http://172.20.0.1/",
    "http://169.254.169.254/",
    "http://[::1]/",
    "http://[fd00::1]/",
    "not a url",
  ]) {
    expect(isSavableLink(url), url).toBe(false);
    expect(
      await saveCapturedSource("w", { kind: "link", title: "", url }),
    ).toEqual({ ok: false, code: "UNSAVABLE_LINK" });
  }
  expect(client.createUrlSource).not.toHaveBeenCalled();
  for (const url of [
    "https://example.com/a",
    "http://172.32.0.1/",
    "https://fdroid.org/",
  ])
    expect(isSavableLink(url), url).toBe(true);
});
