// @vitest-environment jsdom

import assert from "node:assert/strict";
import { act, createElement, Suspense, use, useState } from "react";
import { afterEach, beforeEach, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  redirectTo: "/dashboard",
  prefetched: [] as string[],
}));

vi.mock("@better-auth-ui/react", () => ({
  useAuth: () => ({ redirectTo: state.redirectTo }),
}));

vi.mock("next/navigation", () => {
  const router = {
    prefetch: (href: string) => state.prefetched.push(href),
  };
  return { useRouter: () => router };
});

import { mount, unmountAll } from "@/test/react";
import { SignInRedirectProvider, useSignInRedirect } from "./sign-in-redirect";

beforeEach(() => {
  state.redirectTo = "/dashboard";
  state.prefetched = [];
});

afterEach(async () => {
  await unmountAll();
});

type Controls = ReturnType<typeof useSignInRedirect>;

/** A sign-in view whose "next page" suspends until the test releases it. */
async function mountView() {
  let release = () => {};
  const loading = new Promise<void>((resolve) => {
    release = resolve;
  });
  let controls!: Controls;
  let showNextPage = () => {};

  function NextPage() {
    use(loading);
    return "next page";
  }

  function View() {
    controls = useSignInRedirect();
    const [left, setLeft] = useState(false);
    showNextPage = () => setLeft(true);
    return left ? createElement(NextPage) : `view:${controls.redirectingBy}`;
  }

  const { container } = await mount(
    createElement(
      Suspense,
      { fallback: "fallback" },
      createElement(SignInRedirectProvider, null, createElement(View)),
    ),
  );

  return {
    container,
    controls: () => controls,
    showNextPage: () => showNextPage(),
    release: async () => {
      await act(async () => {
        release();
        await loading;
      });
    },
  };
}

test("stays pending until the destination replaces the view", async () => {
  const view = await mountView();
  assert.equal(view.container.textContent, "view:null");

  await act(async () => {
    view.controls().redirect("form", view.showNextPage);
  });
  assert.equal(view.container.textContent, "view:form");

  await view.release();
  assert.equal(view.container.textContent, "next page");
});

test("stays pending once the browser is leaving the app", async () => {
  const view = await mountView();

  await act(async () => {
    view.controls().leave("google");
  });

  assert.equal(view.container.textContent, "view:google");
});

test("prefetches a dashboard destination", async () => {
  state.redirectTo = "/dashboard/skills?install=x";
  await mountView();
  assert.deepEqual(state.prefetched, ["/dashboard/skills?install=x"]);
});

test("does not prefetch other destinations", async () => {
  for (const redirectTo of [
    "/api/auth/oauth2/authorize?client_id=x",
    "https://example.com/dashboard",
    "/dashboard-elsewhere",
  ]) {
    state.redirectTo = redirectTo;
    await mountView();
  }
  assert.deepEqual(state.prefetched, []);
});
