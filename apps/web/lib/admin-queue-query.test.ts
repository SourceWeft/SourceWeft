import { expect, test } from "vitest";

import {
  changeQueueView,
  changeSkillReportsView,
  changeSkillReviewView,
  DEFAULT_QUEUE_VIEW,
  DEFAULT_SKILL_REPORTS_VIEW,
  DEFAULT_SKILL_REVIEW_VIEW,
  parseQueueView,
  parseSkillReportsView,
  parseSkillReviewView,
  queueViewSearch,
  skillReportsViewSearch,
  skillReviewViewSearch,
} from "./admin-queue-query";

const params = (search: string) => new URLSearchParams(search);

const review = {
  page: 3,
  pageSize: 50,
  listingPage: 4,
  listingSize: 100,
} as const;

test("the defaults are page 1 of 20, open reports, and leave the address empty", () => {
  expect(parseQueueView(params(""))).toEqual({ page: 1, pageSize: 20 });
  expect(parseSkillReviewView(params(""))).toEqual({
    page: 1,
    pageSize: 20,
    listingPage: 1,
    listingSize: 20,
  });
  expect(parseSkillReportsView(params(""))).toEqual({
    page: 1,
    pageSize: 20,
    status: "open",
  });
  expect(queueViewSearch(DEFAULT_QUEUE_VIEW)).toBe("");
  expect(skillReviewViewSearch(DEFAULT_SKILL_REVIEW_VIEW)).toBe("");
  expect(skillReportsViewSearch(DEFAULT_SKILL_REPORTS_VIEW)).toBe("");
});

test("a view with every field set survives a round trip", () => {
  const queue = { page: 2, pageSize: 100 } as const;
  expect(queueViewSearch(queue)).toBe("page=2&size=100");
  expect(parseQueueView(params(queueViewSearch(queue)))).toEqual(queue);

  expect(skillReviewViewSearch(review)).toBe(
    "page=3&size=50&listingPage=4&listingSize=100",
  );
  expect(parseSkillReviewView(params(skillReviewViewSearch(review)))).toEqual(
    review,
  );

  const reports = { page: 2, pageSize: 50, status: "actioned" } as const;
  expect(skillReportsViewSearch(reports)).toBe(
    "page=2&size=50&status=actioned",
  );
  expect(
    parseSkillReportsView(params(skillReportsViewSearch(reports))),
  ).toEqual(reports);
});

test("a bad value becomes the default for that field only", () => {
  expect(
    parseSkillReviewView(
      params("page=0&size=7&listingPage=100001&listingSize=50"),
    ),
  ).toEqual({ page: 1, pageSize: 20, listingPage: 1, listingSize: 50 });
  expect(parseSkillReportsView(params("page=2&status=all"))).toEqual({
    page: 2,
    pageSize: 20,
    status: "open",
  });
});

test("a new size or status returns that list to page 1", () => {
  expect(changeQueueView({ page: 3, pageSize: 20 }, { pageSize: 50 })).toEqual({
    page: 1,
    pageSize: 50,
  });
  expect(
    changeSkillReportsView(
      { page: 3, pageSize: 20, status: "open" },
      { status: "dismissed" },
    ),
  ).toEqual({ page: 1, pageSize: 20, status: "dismissed" });
});

test("the two review queues change apart from each other", () => {
  expect(changeSkillReviewView(review, { pageSize: 20 })).toEqual({
    ...review,
    pageSize: 20,
    page: 1,
  });
  expect(changeSkillReviewView(review, { listingSize: 20 })).toEqual({
    ...review,
    listingSize: 20,
    listingPage: 1,
  });
  expect(changeSkillReviewView(review, { page: 5 })).toEqual({
    ...review,
    page: 5,
  });
  expect(changeSkillReviewView(review, { listingPage: 5 })).toEqual({
    ...review,
    listingPage: 5,
  });
  // The size it already has is not a new size.
  expect(changeSkillReviewView(review, { pageSize: 50 })).toEqual(review);
});
