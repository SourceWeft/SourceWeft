// @vitest-environment jsdom
import { HttpClientError } from "@sourceweft/sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { button, click, flush, mountWithIntl, unmountAll } from "@/test/react";

const state = vi.hoisted(() => ({
  query: "",
  session: {
    data: null as null | { user: { email: string } },
    isPending: false,
    error: null as null | Error,
  },
  replace: vi.fn(),
  createPairing: vi.fn(),
}));
vi.mock("next/navigation", () => {
  const router = { replace: state.replace };
  return {
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(state.query),
  };
});
vi.mock("../../lib/auth-client", () => ({
  authClient: { useSession: () => state.session },
}));
vi.mock("../../lib/sdk", () => ({
  browserDevicesClient: { createPairing: state.createPairing },
}));

import { BrowserPairClient } from "./browser-pair-client";

const challenge = "a".repeat(64);
const goodQuery = `challenge=${challenge}&state=st-1&name=Work+%26+play`;
const redirectUrl =
  "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/browser-pair?code=c1";

const original = window.location;
const assign = vi.fn();

beforeEach(() => {
  state.query = goodQuery;
  state.session = {
    data: { user: { email: "me@example.com" } },
    isPending: false,
    error: null,
  };
  state.replace.mockReset();
  state.createPairing.mockReset().mockResolvedValue({ redirectUrl });
  assign.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...original, assign },
  });
});
afterEach(async () => {
  await unmountAll();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: original,
  });
});

test("says what connecting allows and does nothing until Connect is clicked", async () => {
  const { container } = await mountWithIntl(<BrowserPairClient />);
  await flush(5);
  expect(container.textContent).toContain("Work & play");
  expect(container.textContent).toContain("me@example.com");
  expect(container.textContent).toContain("read");
  expect(button("Connect", container)).toBeTruthy();
  expect(button("Cancel", container)).toBeTruthy();
  expect(state.createPairing).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

test("Connect goes to the server's redirect with only state added", async () => {
  state.query = `${goodQuery}&redirectUrl=https%3A%2F%2Fevil.example&redirect_uri=x`;
  const { container } = await mountWithIntl(<BrowserPairClient />);
  await click(button("Connect", container));
  await flush(5);
  expect(state.createPairing).toHaveBeenCalledExactlyOnceWith({
    challenge,
    name: "Work & play",
  });
  expect(assign).toHaveBeenCalledExactlyOnceWith(`${redirectUrl}&state=st-1`);
});

test("Cancel creates nothing", async () => {
  const close = vi.spyOn(window, "close").mockImplementation(() => {});
  const { container } = await mountWithIntl(<BrowserPairClient />);
  await click(button("Cancel", container));
  expect(close).toHaveBeenCalled();
  expect(state.createPairing).not.toHaveBeenCalled();
  expect(button("Connect", container)).toBeUndefined();
});

const signIn = `/auth/sign-in?redirectTo=${encodeURIComponent(
  `/browser-pair?${new URLSearchParams(goodQuery)}`,
)}`;

test("a signed-out visitor goes through sign-in and comes back to the same request", async () => {
  state.session = { data: null, isPending: false, error: null };
  const { container } = await mountWithIntl(<BrowserPairClient />);
  expect(state.replace).toHaveBeenCalledWith(signIn);
  expect(button("Connect", container)).toBeUndefined();
  const target = new URL(signIn, "https://web.example").searchParams.get(
    "redirectTo",
  )!;
  expect(target.startsWith("/browser-pair?")).toBe(true);
  expect(new URLSearchParams(target.split("?")[1]).get("name")).toBe(
    "Work & play",
  );
});

test("a session that expired before Connect goes back through sign-in", async () => {
  state.createPairing.mockRejectedValue(
    new HttpClientError({
      message: "Unauthorized",
      status: 401,
      statusText: "",
      code: "UNAUTHORIZED",
    }),
  );
  const { container } = await mountWithIntl(<BrowserPairClient />);
  await click(button("Connect", container));
  await flush(5);
  expect(state.replace).toHaveBeenCalledWith(signIn);
  expect(assign).not.toHaveBeenCalled();
});

test("does not send anyone to sign in while the session is unknown", async () => {
  state.session = { data: null, isPending: true, error: null };
  await mountWithIntl(<BrowserPairClient />);
  state.session = { data: null, isPending: false, error: new Error("offline") };
  const { container } = await mountWithIntl(<BrowserPairClient />);
  expect(state.replace).not.toHaveBeenCalled();
  expect(button("Connect", container)).toBeUndefined();
});

test("a failure is reported and Connect can be tried again", async () => {
  state.createPairing.mockRejectedValueOnce(new Error("nope"));
  const { container } = await mountWithIntl(<BrowserPairClient />);
  await click(button("Connect", container));
  await flush(5);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(assign).not.toHaveBeenCalled();
  await click(button("Connect", container));
  await flush(5);
  expect(assign).toHaveBeenCalledTimes(1);
});

test.each([
  "",
  `challenge=short&state=s&name=n`,
  `challenge=${challenge}&name=n`,
  `challenge=${challenge}&state=s`,
])("an incomplete link (%s) offers nothing to confirm", async (query) => {
  state.query = query;
  state.session = { data: null, isPending: false, error: null };
  const { container } = await mountWithIntl(<BrowserPairClient />);
  expect(button("Connect", container)).toBeUndefined();
  expect(state.replace).not.toHaveBeenCalled();
});
