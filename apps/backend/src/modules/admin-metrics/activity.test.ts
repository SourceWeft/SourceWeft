import assert from "node:assert/strict";
import { test } from "vitest";
import {
  type ActiveDay,
  activityWindowDays,
  countActiveUsers,
  countUsersBetween,
} from "./activity";

function active(userId: string, ...daysAgo: number[]): ActiveDay[] {
  return daysAgo.map((day) => ({ userId, daysAgo: day, isNew: false }));
}

const at = (rows: ActiveDay[], day: number) =>
  countActiveUsers(rows, [day]).get(day)!;

test("no activity counts nobody", () => {
  assert.deepEqual(at([], 1), {
    dau: 0,
    newUserDau: 0,
    wau: 0,
    mau: 0,
    longTerm: 0,
  });
});

test("the daily, weekly and monthly windows end on the day asked for", () => {
  const rows = [
    ...active("today", 1),
    ...active("week", 7),
    ...active("older-than-a-week", 8),
    ...active("month", 30),
    ...active("older-than-a-month", 31),
  ];
  const { dau, wau, mau } = at(rows, 1);
  assert.deepEqual({ dau, wau, mau }, { dau: 1, wau: 2, mau: 4 });

  // Seen from the day before yesterday, yesterday has not happened yet.
  assert.equal(at(rows, 2).wau, 2);
  assert.equal(at(rows, 2).mau, 4);
});

test("a new user's day is counted among the actives and separately", () => {
  const rows = [
    { userId: "new", daysAgo: 1, isNew: true },
    ...active("old", 1),
  ];
  assert.equal(at(rows, 1).dau, 2);
  assert.equal(at(rows, 1).newUserDau, 1);
});

test("long-term means three of the four seven-day windows, not three days", () => {
  // Windows ending yesterday: 1–7, 8–14, 15–21, 22–28.
  assert.equal(at(active("a", 1, 8, 15), 1).longTerm, 1);
  assert.equal(at(active("b", 7, 14, 28), 1).longTerm, 1);
  assert.equal(at(active("c", 1, 2, 3, 4, 8), 1).longTerm, 0);
  assert.equal(at(active("d", 1, 8, 29), 1).longTerm, 0);
});

test("people active in a span are counted once", () => {
  const rows = [...active("a", 1, 2, 3), ...active("b", 8)];
  assert.equal(countUsersBetween(rows, 1, 7), 1);
  assert.equal(countUsersBetween(rows, 8, 14), 1);
  assert.equal(countUsersBetween(rows, 1, 14), 2);
});

test("the window reaches both periods and 30 days behind the older end", () => {
  assert.equal(activityWindowDays(7), 37);
  assert.equal(activityWindowDays(30), 60);
  assert.equal(activityWindowDays(90), 180);
});
