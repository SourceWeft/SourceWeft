import assert from "node:assert/strict";
import test from "node:test";
import { BookstackError } from "../src/errors";
import { pageUrl, parseSiteUrl, siteHostOf } from "../src/site-url";

const isCode = (code: string) => (e: unknown) =>
  e instanceof BookstackError && e.code === code;

test("accepts a plain host and returns it unchanged", () => {
  assert.equal(
    parseSiteUrl("https://docs.example.com"),
    "https://docs.example.com",
  );
});

test("lowercases the host and trims one trailing slash", () => {
  assert.equal(
    parseSiteUrl("https://Docs.Example.com/"),
    "https://docs.example.com",
  );
  assert.equal(
    parseSiteUrl("https://Example.com/Wiki/Team/"),
    "https://example.com/Wiki/Team",
  );
});

test("accepts a subfolder, a punycode host and dotted subfolder names", () => {
  assert.equal(
    parseSiteUrl("https://example.com/bookstack"),
    "https://example.com/bookstack",
  );
  assert.equal(
    parseSiteUrl("https://xn--e1afmkfd.xn--p1ai"),
    "https://xn--e1afmkfd.xn--p1ai",
  );
  assert.equal(
    parseSiteUrl("https://x.example.org/v1.2/wiki_a~b"),
    "https://x.example.org/v1.2/wiki_a~b",
  );
});

test("the 512-character limit is inclusive", () => {
  const head = "https://example.com/";
  const ok = head + "a".repeat(512 - head.length);
  assert.equal(ok.length, 512);
  assert.equal(parseSiteUrl(ok), ok);
  assert.throws(() => parseSiteUrl(`${ok}a`), isCode("SITE_URL_INVALID"));
});

const REJECTED: [string, unknown][] = [
  ["not a string: null", null],
  ["not a string: number", 5],
  ["empty", ""],
  ["http", "http://docs.example.com"],
  ["other scheme", "ftp://docs.example.com"],
  ["no scheme", "docs.example.com"],
  ["uppercase scheme", "HTTPS://docs.example.com"],
  ["leading whitespace", " https://docs.example.com"],
  ["trailing whitespace", "https://docs.example.com "],
  ["IPv4", "https://127.0.0.1"],
  ["IPv4 with path", "https://192.168.1.1/wiki"],
  ["public IPv4", "https://8.8.8.8"],
  ["decimal host", "https://2130706433"],
  ["hex host", "https://0x7f000001"],
  ["dotted hex host", "https://0x7f.0x0.0x0.0x1"],
  ["octal-ish host", "https://0177.0.0.1"],
  ["bracketed IPv6", "https://[::1]"],
  ["localhost", "https://localhost"],
  ["localhost uppercase", "https://LOCALHOST"],
  ["localhost with path", "https://localhost/wiki"],
  ["localhost subdomain", "https://wiki.localhost"],
  ["local suffix", "https://wiki.local"],
  ["internal suffix", "https://wiki.internal"],
  ["single label", "https://intranet"],
  ["empty label", "https://example..com"],
  ["leading dot", "https://.example.com"],
  ["trailing dot", "https://example.com."],
  ["leading hyphen label", "https://-a.example.com"],
  ["trailing hyphen label", "https://a-.example.com"],
  ["underscore host", "https://a_b.example.com"],
  ["non-ascii host", "https://münchen.example.com"],
  ["label over 63", `https://${"a".repeat(64)}.example.com`],
  ["host over 253", `https://${"a.".repeat(130)}com`],
  ["port", "https://example.com:8443"],
  ["port with path", "https://example.com:443/wiki"],
  ["userinfo", "https://user:pass@example.com"],
  ["user only", "https://user@example.com"],
  ["query", "https://example.com/?a=1"],
  ["empty query", "https://example.com/wiki?"],
  ["fragment", "https://example.com/#top"],
  ["empty fragment", "https://example.com/wiki#"],
  ["dot segment", "https://example.com/."],
  ["dot-dot segment", "https://example.com/.."],
  ["dot-dot in the middle", "https://example.com/a/../b"],
  ["dot in the middle", "https://example.com/a/./b"],
  ["double slash", "https://example.com//"],
  ["double slash in path", "https://example.com/a//b"],
  ["double slash after host", "https://example.com//a"],
  ["percent-encoded dots", "https://example.com/%2e%2e"],
  ["percent sign", "https://example.com/100%"],
  ["backslash", "https://example.com\\a"],
  ["space in path", "https://example.com/a b"],
  ["control character", "https://example.com/a\nb"],
  ["length 513", `https://example.com/${"a".repeat(513 - 20)}`],
];

for (const [label, value] of REJECTED) {
  test(`rejects ${label}`, () => {
    assert.throws(
      () => parseSiteUrl(value as string),
      isCode("SITE_URL_INVALID"),
      label,
    );
  });
}

test("siteHostOf returns the lower-case host of a validated base", () => {
  assert.equal(siteHostOf("https://example.com"), "example.com");
  assert.equal(siteHostOf("https://example.com/wiki/team"), "example.com");
  assert.equal(siteHostOf("https://Sub.Example.co.uk"), "sub.example.co.uk");
  assert.throws(
    () => siteHostOf("http://example.com"),
    isCode("SITE_URL_INVALID"),
  );
});

test("pageUrl joins the site base, the book slug and the page slug", () => {
  assert.equal(
    pageUrl("https://docs.example.com", "handbook", "getting-started"),
    "https://docs.example.com/books/handbook/page/getting-started",
  );
});

test("pageUrl keeps a subfolder and ignores a trailing slash on the base", () => {
  assert.equal(
    pageUrl("https://example.com/wiki", "a.b_c~d-e", "P1"),
    "https://example.com/wiki/books/a.b_c~d-e/page/P1",
  );
  assert.equal(
    pageUrl("https://Example.com/wiki/", "b", "p"),
    "https://example.com/wiki/books/b/page/p",
  );
});

test("pageUrl accepts a slug of exactly 255 characters", () => {
  const slug = "a".repeat(255);
  assert.equal(
    pageUrl("https://example.com", slug, slug),
    `https://example.com/books/${slug}/page/${slug}`,
  );
});

const BAD_SLUGS: [string, unknown][] = [
  ["empty", ""],
  ["dot", "."],
  ["dot-dot", ".."],
  ["dots only", "..."],
  ["slash", "a/b"],
  ["leading slash", "/a"],
  ["encoded slash", "a%2fb"],
  ["encoded dots", "%2e%2e"],
  ["percent", "100%"],
  ["backslash", "a\\b"],
  ["space", "a b"],
  ["newline", "a\nb"],
  ["query", "a?b"],
  ["fragment", "a#b"],
  ["colon", "javascript:alert"],
  ["scheme", "https://evil.example"],
  ["at sign", "a@b"],
  ["non-ascii", "straße"],
  ["256 characters", "a".repeat(256)],
  ["null", null],
  ["number", 5],
];

for (const [label, bad] of BAD_SLUGS) {
  test(`pageUrl rejects a hostile page slug: ${label}`, () => {
    assert.throws(
      () => pageUrl("https://example.com", "book", bad as string),
      isCode("LINK_INVALID"),
    );
  });
  test(`pageUrl rejects a hostile book slug: ${label}`, () => {
    assert.throws(
      () => pageUrl("https://example.com", bad as string, "page"),
      isCode("LINK_INVALID"),
    );
  });
}

test("pageUrl refuses an invalid site base", () => {
  assert.throws(
    () => pageUrl("http://example.com", "b", "p"),
    isCode("SITE_URL_INVALID"),
  );
});
