import { describe, expect, test } from "vitest";
import {
  DEV_ACCOUNT_CONNECTOR_TYPE,
  DEV_CONNECTOR_TYPE,
  devSourceItem,
  isAcceptableDevApiKey,
  isAcceptableDevUsername,
  parseDevSourceName,
} from "./dev-account";

describe("DEV connector types", () => {
  test("name the public and the account connector", () => {
    expect(DEV_CONNECTOR_TYPE).toBe("dev");
    expect(DEV_ACCOUNT_CONNECTOR_TYPE).toBe("dev_account");
  });
});

describe("isAcceptableDevUsername", () => {
  test.each(["ben", "Ben_2", "a", "x".repeat(30), "under_score"])(
    "accepts %s",
    (value) => {
      expect(isAcceptableDevUsername(value)).toBe(true);
    },
  );

  test.each([
    "",
    "x".repeat(31),
    "ben-dev",
    "ben dev",
    "ben:dev",
    "ben/dev",
    "@ben",
    "bén",
  ])("rejects %j", (value) => {
    expect(isAcceptableDevUsername(value)).toBe(false);
  });
});

describe("isAcceptableDevApiKey", () => {
  test("needs a non-empty key of bounded length", () => {
    expect(isAcceptableDevApiKey("abc123")).toBe(true);
    expect(isAcceptableDevApiKey("")).toBe(false);
    expect(isAcceptableDevApiKey("k".repeat(2001))).toBe(false);
  });
});

describe("parseDevSourceName", () => {
  test.each([
    ["ben", "ben"],
    ["  Ben  ", "ben"],
    ["@Ben", "ben"],
    ["devteam", "devteam"],
    ["https://dev.to/Ben", "ben"],
    ["https://dev.to/ben/", "ben"],
    ["https://www.dev.to/ben", "ben"],
    ["dev.to/ben", "ben"],
    ["http://dev.to/ben", "ben"],
  ])("reads %j as %s", (raw, expected) => {
    expect(parseDevSourceName(raw)).toBe(expected);
  });

  test.each([
    "",
    "   ",
    "x".repeat(31),
    "ben-dev",
    "ben dev",
    // An article link is not a user or organization: the first path segment
    // would silently select the wrong thing.
    "https://dev.to/ben/some-article-1abc",
    "https://example.com/ben",
    "https://dev.to/",
    "https://dev.to:8080/ben",
    "https://user:pw@dev.to/ben",
    "https://dev.to/ben?x=1",
    "https://dev.to/ben#top",
    "https://dev.to/t/javascript/extra",
  ])("rejects %j", (raw) => {
    expect(parseDevSourceName(raw)).toBeNull();
  });
});

describe("devSourceItem", () => {
  test("builds a kind-qualified item with a lower-case name", () => {
    expect(devSourceItem("user", "ben")).toEqual({
      id: "user:ben",
      kind: "user",
    });
    expect(devSourceItem("org", "devteam")).toEqual({
      id: "org:devteam",
      kind: "org",
    });
  });
});
