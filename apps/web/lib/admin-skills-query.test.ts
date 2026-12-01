import { listSkillMarketAdminSkillsQuerySchema } from "@sourceweft/contracts";
import { expect, test } from "vitest";

import {
  changeSkillsView,
  DEFAULT_SKILLS_VIEW,
  parseSkillsView,
  skillsViewSearch,
} from "./admin-skills-query";

const parse = (search: string) => parseSkillsView(new URLSearchParams(search));

const full = {
  page: 3,
  pageSize: 50,
  sort: "installs",
  order: "asc",
  query: "a&b =c",
  standing: "owner_held",
  featured: "true",
  verified: "false",
  claimed: "true",
  flagged: "false",
  reported: "true",
} as const;

test("the default view is the contract's default query", () => {
  expect(DEFAULT_SKILLS_VIEW).toEqual({
    ...listSkillMarketAdminSkillsQuerySchema.parse({}),
    query: "",
  });
  expect(parse("")).toEqual(DEFAULT_SKILLS_VIEW);
  expect(skillsViewSearch(DEFAULT_SKILLS_VIEW)).toBe("");
});

test("a view with every field set survives a round trip", () => {
  expect(skillsViewSearch(full)).toBe(
    "q=a%26b+%3Dc&page=3&size=50&sort=installs&order=asc&standing=owner_held" +
      "&featured=true&verified=false&claimed=true&flagged=false&reported=true",
  );
  expect(parse(skillsViewSearch(full))).toEqual(full);
});

test("a bad value becomes the default for that field only", () => {
  expect(
    parse("page=0&size=7&sort=drop&standing=x&featured=yes&q=pdf"),
  ).toEqual({ ...DEFAULT_SKILLS_VIEW, query: "pdf" });
  expect(parse("page=2&order=up&verified=1&claimed=false")).toEqual({
    ...DEFAULT_SKILLS_VIEW,
    page: 2,
    claimed: "false",
  });
  expect(parse(`q=${"a".repeat(201)}&sort=name`)).toEqual({
    ...DEFAULT_SKILLS_VIEW,
    sort: "name",
  });
});

test("the query is trimmed, and omitted when blank", () => {
  expect(parse("q=%20pdf%20").query).toBe("pdf");
  expect(skillsViewSearch({ ...DEFAULT_SKILLS_VIEW, query: "  " })).toBe("");
});

test("changing anything but the page returns to page 1", () => {
  expect(changeSkillsView(full, { featured: "false" }).page).toBe(1);
  expect(changeSkillsView(full, { standing: undefined }).page).toBe(1);
  expect(changeSkillsView(full, { page: 4 })).toEqual({ ...full, page: 4 });
});
