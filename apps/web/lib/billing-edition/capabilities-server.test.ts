import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn }));

import { resolveDeploymentCapabilities } from "./capabilities-server";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("INTERNAL_API_BASE_URL", "http://api:3001/");
  vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("server rendering reads deployment capabilities anonymously over the internal API", async () => {
  const core = {
    edition: "core",
    billingRuntimeApiVersion: 1,
    billing: {
      available: false,
      mode: null,
      checkout: false,
      teamSubscriptions: false,
      topup: false,
    },
  };
  fetchMock.mockResolvedValue(Response.json(core));
  expect(await resolveDeploymentCapabilities()).toEqual(core);
  expect(fetchMock).toHaveBeenCalledWith(
    "http://api:3001/v1/deployment/capabilities",
    expect.objectContaining({ credentials: "omit" }),
  );
});

test("an invalid response leaves the client unseeded without a public retry", async () => {
  fetchMock.mockResolvedValue(Response.json({ edition: "core" }));
  expect(await resolveDeploymentCapabilities()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("production never sends a request when the internal origin is missing", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("INTERNAL_API_BASE_URL", "");
  vi.stubEnv("PUBLIC_API_BASE_URL", "https://public.example");
  expect(await resolveDeploymentCapabilities()).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
