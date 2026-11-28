import { afterEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../../lib/internal-api-base-url", () => ({
  internalApiBaseUrl: () => "http://api.internal",
}));

import { GET } from "./route";

afterEach(() => vi.unstubAllGlobals());

function stubApi(response: Response) {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test("serves the key the API publishes as plain text", async () => {
  const fetchMock = stubApi(new Response("abcd1234-key"));
  const response = await GET();
  expect(fetchMock).toHaveBeenCalledWith(
    "http://api.internal/v1/indexnow/key",
    { cache: "no-store" },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/plain");
  expect(await response.text()).toBe("abcd1234-key");
});

test("is not found while IndexNow is off", async () => {
  stubApi(new Response("", { status: 404 }));
  expect((await GET()).status).toBe(404);
});

test("an API failure is reported as unavailable, not as a missing key", async () => {
  stubApi(new Response("", { status: 500 }));
  expect((await GET()).status).toBe(503);
});
