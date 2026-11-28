import { describe, expect, test } from "vitest";

import {
  BOOKSTACK_CONNECTOR_TYPE,
  BOOKSTACK_SITE_URL_MAX_LENGTH,
  BOOKSTACK_TOKEN_MAX_LENGTH,
  isAcceptableBookstackSiteUrl,
  isAcceptableBookstackTokenId,
  isAcceptableBookstackTokenSecret,
  normalizeBookstackSiteUrl,
} from "./bookstack-site-url";

test("the connector type matches the backend", () => {
  expect(BOOKSTACK_CONNECTOR_TYPE).toBe("bookstack");
});

describe("isAcceptableBookstackSiteUrl", () => {
  test.each([
    "https://wiki.example.com",
    "https://wiki.example.com/",
    "https://Docs.Example.COM/Books/Internal/",
    "https://xn--e1afmkfd.xn--p1ai",
    "https://x.example.org/wiki/v1.2/book_a~b",
  ])("accepts %s", (value) => {
    expect(isAcceptableBookstackSiteUrl(value)).toBe(true);
  });

  test("the length limit is inclusive", () => {
    const prefix = "https://wiki.example.com/";
    const ok =
      prefix + "a".repeat(BOOKSTACK_SITE_URL_MAX_LENGTH - prefix.length);
    expect(ok).toHaveLength(BOOKSTACK_SITE_URL_MAX_LENGTH);
    expect(isAcceptableBookstackSiteUrl(ok)).toBe(true);
    expect(isAcceptableBookstackSiteUrl(`${ok}a`)).toBe(false);
  });

  test.each([
    ["empty", ""],
    ["http", "http://wiki.example.com"],
    ["no scheme", "wiki.example.com"],
    ["uppercase scheme", "HTTPS://wiki.example.com"],
    ["leading whitespace", " https://wiki.example.com"],
    ["trailing whitespace", "https://wiki.example.com "],
    ["userinfo", "https://user:pw@wiki.example.com"],
    ["userinfo without password", "https://user@wiki.example.com"],
    ["query", "https://wiki.example.com/?a=1"],
    ["fragment", "https://wiki.example.com/#top"],
    ["port", "https://wiki.example.com:6875"],
    ["IPv4", "https://127.0.0.1"],
    ["public IPv4", "https://8.8.8.8/wiki"],
    ["decimal host", "https://2130706433"],
    ["hex host", "https://0x7f000001"],
    ["IPv6 literal", "https://[::1]"],
    ["localhost", "https://localhost"],
    ["localhost subdomain", "https://wiki.localhost"],
    [".local host", "https://wiki.local"],
    [".internal host", "https://wiki.internal"],
    ["single-label host", "https://wiki"],
    ["empty label", "https://wiki..example.com"],
    ["label starting with a hyphen", "https://-wiki.example.com"],
    ["dot segment", "https://wiki.example.com/../books"],
    ["empty path segment", "https://wiki.example.com//x"],
    ["percent sign", "https://wiki.example.com/%2e%2e"],
    ["backslash", "https://wiki.example.com\\x"],
    ["non-ASCII host", "https://вики.example.com"],
  ])("rejects %s", (_label, value) => {
    expect(isAcceptableBookstackSiteUrl(value)).toBe(false);
  });
});

describe("normalizeBookstackSiteUrl", () => {
  test("lowercases the host and trims one trailing slash", () => {
    expect(normalizeBookstackSiteUrl("https://Wiki.Example.COM/")).toBe(
      "https://wiki.example.com",
    );
    expect(normalizeBookstackSiteUrl("https://wiki.example.com/Books/")).toBe(
      "https://wiki.example.com/Books",
    );
  });

  test("keeps a bare address and a subfolder as they are", () => {
    expect(normalizeBookstackSiteUrl("https://wiki.example.com")).toBe(
      "https://wiki.example.com",
    );
    expect(normalizeBookstackSiteUrl("https://wiki.example.com/a/b")).toBe(
      "https://wiki.example.com/a/b",
    );
  });
});

describe("token fields", () => {
  test.each([
    "abc123",
    "A".repeat(32),
    "a-b_c.d~e",
    "x".repeat(BOOKSTACK_TOKEN_MAX_LENGTH),
  ])("accepts the token id %s", (value) => {
    expect(isAcceptableBookstackTokenId(value)).toBe(true);
  });

  test.each([
    ["empty", ""],
    ["a space", "abc def"],
    ["a tab", "abc\tdef"],
    ["a newline", "abc\ndef"],
    ["a colon (it joins id and secret in the header)", "abc:def"],
    ["non-ASCII", "abcé"],
    ["too long", "x".repeat(BOOKSTACK_TOKEN_MAX_LENGTH + 1)],
  ])("rejects a token id with %s", (_label, value) => {
    expect(isAcceptableBookstackTokenId(value)).toBe(false);
  });

  test.each(["abc123", "a:b", "x".repeat(BOOKSTACK_TOKEN_MAX_LENGTH)])(
    "accepts the token secret %s",
    (value) => {
      expect(isAcceptableBookstackTokenSecret(value)).toBe(true);
    },
  );

  test.each([
    ["empty", ""],
    ["a space", "abc def"],
    ["a newline", "abc\ndef"],
    ["non-ASCII", "abcé"],
    ["too long", "x".repeat(BOOKSTACK_TOKEN_MAX_LENGTH + 1)],
  ])("rejects a token secret with %s", (_label, value) => {
    expect(isAcceptableBookstackTokenSecret(value)).toBe(false);
  });
});
