import { Hono } from "hono";
import { beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: true,
  extensionId: null as string | null,
  createPairing: vi.fn(),
  claimPairing: vi.fn(),
  listBrowserDevices: vi.fn(),
  revokeBrowserDevice: vi.fn(),
  getThreadBrowser: vi.fn(),
  setThreadBrowser: vi.fn(),
}));
vi.mock("../../shared/config", () => ({
  config: {
    auth: {
      get extensionId() {
        return state.extensionId;
      },
      webBaseUrl: "https://web.example/app",
    },
  },
}));
vi.mock("../middleware/auth-session", () => ({
  requireSession: async () =>
    state.session
      ? { user: { id: "owner" }, session: { id: "session" } }
      : null,
}));
vi.mock("../../modules/browser/pairing", () => ({
  createPairing: state.createPairing,
  claimPairing: state.claimPairing,
  listBrowserDevices: state.listBrowserDevices,
  revokeBrowserDevice: state.revokeBrowserDevice,
}));
vi.mock("../../modules/browser/binding", () => ({
  getThreadBrowser: state.getThreadBrowser,
  setThreadBrowser: state.setThreadBrowser,
}));

import { toApiError, ApiResponse } from "../response/api-response";
import { registerBrowserDeviceRoutes } from "./browser-devices";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const WEB = "https://web.example";
const challenge = "a".repeat(64);

function app() {
  const hono = new Hono();
  hono.onError((error, c) => ApiResponse.error(c, toApiError(error)));
  registerBrowserDeviceRoutes(hono);
  return hono;
}

function post(path: string, body: unknown, origin?: string) {
  return app().request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(origin === undefined ? {} : { origin }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const createRequest = (origin?: string, body: unknown = undefined) =>
  post(
    "/v1/browser-devices/pairings",
    body ?? { challenge, name: "Work laptop" },
    origin,
  );

beforeEach(() => {
  state.session = true;
  state.extensionId = ID;
  state.createPairing.mockReset().mockResolvedValue({ code: "the-code" });
  state.claimPairing
    .mockReset()
    .mockResolvedValue({ id: "d", userId: "owner", token: "t" });
  state.listBrowserDevices.mockReset().mockResolvedValue([]);
  state.revokeBrowserDevice.mockReset().mockResolvedValue(undefined);
  state.getThreadBrowser.mockReset().mockResolvedValue(null);
  state.setThreadBrowser.mockReset().mockResolvedValue(undefined);
});

test("returns a redirect built on the configured extension's chromiumapp.org host", async () => {
  const response = await createRequest(WEB);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    redirectUrl: `https://${ID}.chromiumapp.org/browser-pair?code=the-code`,
  });
  expect(state.createPairing).toHaveBeenCalledWith("owner", {
    challenge,
    name: "Work laptop",
  });
});

test("the request cannot choose where the code goes", async () => {
  const response = await createRequest(WEB, {
    challenge,
    name: "x",
    redirectUrl: "https://evil.example/",
  });
  expect(response.status).toBe(400);
  expect(state.createPairing).not.toHaveBeenCalled();
});

test.each([
  undefined,
  "null",
  "https://evil.example",
  `chrome-extension://${ID}`,
  `https://${ID}.chromiumapp.org`,
  "https://web.example.evil.example",
  "http://web.example",
])("an Origin of %s is refused with 403", async (origin) => {
  expect((await createRequest(origin)).status).toBe(403);
  expect(state.createPairing).not.toHaveBeenCalled();
});

test("creating a pairing needs a session", async () => {
  state.session = false;
  expect((await createRequest(WEB)).status).toBe(401);
  expect(state.createPairing).not.toHaveBeenCalled();
});

test("without a configured extension, pairing and claim are 404", async () => {
  state.extensionId = null;
  expect((await createRequest(WEB)).status).toBe(404);
  const claim = await post("/v1/browser-devices/claim", {
    code: "c",
    verifier: "v",
  });
  expect(claim.status).toBe(404);
  expect(state.createPairing).not.toHaveBeenCalled();
  expect(state.claimPairing).not.toHaveBeenCalled();
});

test.each([
  { challenge: "A".repeat(64), name: "x" },
  { challenge: "a".repeat(63), name: "x" },
  { challenge, name: "   " },
  { challenge, name: "n".repeat(257) },
  "not json",
])("rejects a malformed pairing request %#", async (body) => {
  expect((await createRequest(WEB, body)).status).toBe(400);
  expect(state.createPairing).not.toHaveBeenCalled();
});

test("claim needs no session and no Origin, only the code and verifier", async () => {
  state.session = false;
  const response = await post("/v1/browser-devices/claim", {
    code: "c",
    verifier: "v",
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    id: "d",
    userId: "owner",
    token: "t",
  });
  expect(state.claimPairing).toHaveBeenCalledWith({
    code: "c",
    verifier: "v",
  });
});

test("a malformed claim does not echo what was sent", async () => {
  const response = await post("/v1/browser-devices/claim", {
    code: "secret-code",
    userId: "someone",
  });
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("secret-code");
  expect(state.claimPairing).not.toHaveBeenCalled();
});

test("listing and revoking act as the signed-in user", async () => {
  state.listBrowserDevices.mockResolvedValue([
    {
      id: "d",
      name: "B",
      online: false,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    },
  ]);
  const list = await app().request("/v1/browser-devices");
  expect(await list.json()).toEqual({
    devices: [
      {
        id: "d",
        name: "B",
        online: false,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });
  expect(state.listBrowserDevices).toHaveBeenCalledWith("owner");

  const revoke = await app().request("/v1/browser-devices/d", {
    method: "DELETE",
  });
  expect(revoke.status).toBe(200);
  expect(state.revokeBrowserDevice).toHaveBeenCalledWith("owner", "d");
});

test("listing and revoking need a session", async () => {
  state.session = false;
  expect((await app().request("/v1/browser-devices")).status).toBe(401);
  const revoke = await app().request("/v1/browser-devices/d", {
    method: "DELETE",
  });
  expect(revoke.status).toBe(401);
  expect(state.revokeBrowserDevice).not.toHaveBeenCalled();
});

test("reading a chat's browser acts as the signed-in user", async () => {
  state.getThreadBrowser.mockResolvedValue({
    deviceId: "d",
    name: "Work laptop",
    online: true,
  });
  const response = await app().request("/v1/browser-devices/threads/t_1");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    browser: { deviceId: "d", name: "Work laptop", online: true },
  });
  expect(state.getThreadBrowser).toHaveBeenCalledWith("owner", "t_1");
});

test("setting a chat's browser parses the body and returns the fresh binding", async () => {
  state.getThreadBrowser.mockResolvedValue({
    deviceId: "d",
    name: "Work laptop",
    online: false,
  });
  const response = await app().request("/v1/browser-devices/threads/t_1", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: "d" }),
  });
  expect(response.status).toBe(200);
  expect(state.setThreadBrowser).toHaveBeenCalledWith("owner", "t_1", "d");
  expect(await response.json()).toEqual({
    browser: { deviceId: "d", name: "Work laptop", online: false },
  });
});

test("clearing a chat's browser passes deviceId null", async () => {
  const response = await app().request("/v1/browser-devices/threads/t_1", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: null }),
  });
  expect(response.status).toBe(200);
  expect(state.setThreadBrowser).toHaveBeenCalledWith("owner", "t_1", null);
});

test("a malformed set-browser body is rejected and nothing is written", async () => {
  for (const body of [{ deviceId: 7 }, { deviceId: "" }, { other: "x" }]) {
    const response = await app().request("/v1/browser-devices/threads/t_1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
  }
  expect(state.setThreadBrowser).not.toHaveBeenCalled();
});

test("reading or setting a chat's browser needs a session", async () => {
  state.session = false;
  expect(
    (await app().request("/v1/browser-devices/threads/t_1")).status,
  ).toBe(401);
  const put = await app().request("/v1/browser-devices/threads/t_1", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: "d" }),
  });
  expect(put.status).toBe(401);
  expect(state.getThreadBrowser).not.toHaveBeenCalled();
  expect(state.setThreadBrowser).not.toHaveBeenCalled();
});
