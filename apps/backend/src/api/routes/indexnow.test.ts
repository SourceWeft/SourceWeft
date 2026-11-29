import { beforeEach, expect, test, vi } from "vitest";
import { createRouteTestApp } from "../../test/hono";

const mocks = vi.hoisted(() => ({ key: vi.fn() }));
vi.mock("../../modules/indexnow", () => ({ publishedIndexNowKey: mocks.key }));

import { registerIndexNowRoutes } from "./indexnow";

beforeEach(() => vi.resetAllMocks());

test("publishes the key as plain text without a session", async () => {
  mocks.key.mockReturnValue("abcd1234-key");
  const response = await createRouteTestApp(registerIndexNowRoutes).request(
    "/v1/indexnow/key",
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/plain");
  expect(await response.text()).toBe("abcd1234-key");
});

test("is not found while IndexNow is off", async () => {
  mocks.key.mockReturnValue(null);
  const response = await createRouteTestApp(registerIndexNowRoutes).request(
    "/v1/indexnow/key",
  );
  expect(response.status).toBe(404);
});
