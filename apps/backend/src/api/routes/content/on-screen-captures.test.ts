import { beforeEach, expect, test, vi } from "vitest";
import { Hono } from "hono";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("../../../modules/on-screen-context/captures", () => ({
  CAPTURE_MAX_BYTES: 2 * 1024 * 1024,
  uploadCaptureForWaitingCall: mocks.upload,
}));
vi.mock("../../middleware/auth-session", () => ({
  requireSession: mocks.session,
  getSessionUserId: (session: { user: { id: string } }) => session.user.id,
}));

import { ApiResponse, toApiError } from "../../response/api-response";
import { registerOnScreenCaptureRoutes } from "./on-screen-captures";

const app = new Hono();
const routes = new Hono();
registerOnScreenCaptureRoutes(routes);
app.route("/v1/workspaces/:workspaceId", routes);
app.onError((error, c) => ApiResponse.error(c, toApiError(error)));

const page = {
  url: "https://example.com/a",
  title: "A",
  text: "SECRET_PAGE_TEXT",
  kind: "page",
  truncated: false,
};

function post(body: unknown) {
  return app.request(
    "/v1/workspaces/ws-1/threads/thread-1/on-screen-captures",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({ user: { id: "user-1" } });
  mocks.upload.mockReset().mockResolvedValue({ captureId: "cap-1" });
});

test("uploads the read pages for the caller and answers with the captureId", async () => {
  const response = await post({ toolCallId: "call_1", pages: [page] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ captureId: "cap-1" });
  expect(mocks.upload).toHaveBeenCalledWith({
    workspaceId: "ws-1",
    threadId: "thread-1",
    userId: "user-1",
    toolCallId: "call_1",
    pages: [page],
  });
});

test("needs a session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post({ toolCallId: "call_1", pages: [page] })).status).toBe(
    401,
  );
  expect(mocks.upload).not.toHaveBeenCalled();
});

test("refuses a malformed upload without echoing the page", async () => {
  for (const body of [
    { toolCallId: "call_1", pages: [] },
    { toolCallId: "call_1", pages: [{ ...page, text: 5 }] },
    "not json",
  ]) {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("SECRET_PAGE_TEXT");
  }
  expect(mocks.upload).not.toHaveBeenCalled();
});

test("refuses an upload over the size limit", async () => {
  const response = await post({
    toolCallId: "call_1",
    pages: [{ ...page, text: "x".repeat(3 * 1024 * 1024) }],
  });
  expect(response.status).toBe(413);
  expect(mocks.upload).not.toHaveBeenCalled();
});
