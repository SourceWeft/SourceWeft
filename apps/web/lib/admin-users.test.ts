import { afterEach, expect, test, vi } from "vitest";

import { suspendAdminUser, unsuspendAdminUser } from "./admin-users";

afterEach(() => vi.unstubAllGlobals());

function stubFetch() {
  const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  return () => {
    const [url, init] = fetch.mock.calls.at(-1) as unknown as [
      string,
      RequestInit,
    ];
    return { url, method: init.method, body: init.body };
  };
}

test("suspend posts the reason and restore deletes with an optional one", async () => {
  const last = stubFetch();
  const path = /\/v1\/admin\/users\/a%2Fb\/suspension$/;

  await suspendAdminUser("a/b", "Spam");
  expect(last().url).toMatch(path);
  expect(last()).toMatchObject({ method: "POST", body: '{"reason":"Spam"}' });

  await unsuspendAdminUser("a/b", "Appealed");
  expect(last().url).toMatch(path);
  expect(last()).toMatchObject({
    method: "DELETE",
    body: '{"reason":"Appealed"}',
  });

  await unsuspendAdminUser("a/b");
  expect(last()).toMatchObject({ method: "DELETE", body: undefined });
});
