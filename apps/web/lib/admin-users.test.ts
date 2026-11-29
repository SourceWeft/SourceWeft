import { afterEach, expect, test, vi } from "vitest";

import {
  listAdminUsers,
  suspendAdminUser,
  unsuspendAdminUser,
} from "./admin-users";
import { DEFAULT_USERS_VIEW } from "./admin-users-query";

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

test("the user list sends the view's page, sort and filters", async () => {
  const last = stubFetch();

  await listAdminUsers(DEFAULT_USERS_VIEW);
  expect(last().url).toMatch(
    /\/v1\/admin\/users\?page=1&pageSize=20&sort=createdAt&order=desc$/,
  );
  expect(last().method).toBe("GET");

  await listAdminUsers({
    page: 3,
    pageSize: 50,
    sort: "email",
    order: "asc",
    query: "  ann  ",
    status: "suspended",
    verified: "false",
    plan: "individual_free",
  });
  expect(last().url).toMatch(
    /\?page=3&pageSize=50&sort=email&order=asc&query=ann&status=suspended&verified=false&plan=individual_free$/,
  );

  await listAdminUsers({ ...DEFAULT_USERS_VIEW, query: "   " });
  expect(last().url).not.toContain("query=");
});
