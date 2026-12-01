import { afterEach, expect, test, vi } from "vitest";

import { DEFAULT_SKILLS_VIEW } from "./admin-skills-query";
import {
  errorStatus,
  listSkillMarketAdminSkills,
  listSkillMarketEvents,
} from "./skill-market-audit";

afterEach(() => vi.unstubAllGlobals());

function stubFetch() {
  const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  return () => {
    const [url] = fetch.mock.calls.at(-1) as unknown as [string];
    return url.slice(url.indexOf("/v1/"));
  };
}

const BASE = "/v1/skills/registry/admin";

test("the all-skills request pages, sorts and carries only the set filters", async () => {
  const url = stubFetch();

  await listSkillMarketAdminSkills(DEFAULT_SKILLS_VIEW);
  expect(url()).toBe(
    `${BASE}/skills?page=1&pageSize=20&sort=updatedAt&order=desc`,
  );

  await listSkillMarketAdminSkills({
    page: 2,
    pageSize: 50,
    sort: "name",
    order: "asc",
    query: "  pdf tools ",
    standing: "owner_held",
    featured: "false",
    reported: "true",
  });
  expect(url()).toBe(
    `${BASE}/skills?page=2&pageSize=50&sort=name&order=asc&q=pdf+tools&standing=owner_held&featured=false&reported=true`,
  );
});

test("the events request asks for one page", async () => {
  const url = stubFetch();
  await listSkillMarketEvents({ page: 3, pageSize: 100 });
  expect(url()).toBe(`${BASE}/events?page=3&pageSize=100`);
});

test("errorStatus reads the HTTP status off a failed call", () => {
  expect(errorStatus({ status: 403 })).toBe(403);
  expect(errorStatus(new Error("x"))).toBeNull();
  expect(errorStatus(null)).toBeNull();
});
