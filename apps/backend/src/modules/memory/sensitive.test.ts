import { expect, test } from "vitest";
import { containsSensitiveContent } from "./sensitive";

test("each secret or identifier class is caught", () => {
  const hits: Array<[string, string]> = [
    ["bearer token", "Authorization: Bearer abcdef0123456789ABCDEF"],
    ["sk- hyphenated key", "my key is sk-proj-abcdef0123456789ABCDEFGH"],
    ["github token", "token ghp_abcdefghijklmnopqrstuvwxyz0123"],
    ["jwt", "jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"],
    ["aws access key", "AKIAIOSFODNN7EXAMPLE"],
    ["pem header", "-----BEGIN RSA PRIVATE KEY-----"],
    ["luhn-valid card", "card 4111111111111111 on file"],
    // Valid GB 11643 checksum, birthdate 1949-12-01.
    ["china resident id", "id 110105194912010019"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }
});

test("a credential keyword fires only with a real assignment", () => {
  const hits: Array<[string, string]> = [
    ["named secret, quoted", 'api_key="s3cr3tValueGoesHere"'],
    ["equals", "password=hunter22"],
    ["colon", "password: hunter22"],
    ["english is", "my password is hunter22"],
    ["chinese 是", "密码是hunter22"],
    ["chinese fullwidth colon", "密码：hunter22"],
    ["token equals", "access_token=abcdef123456"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  const misses: Array<[string, string]> = [
    ["password in prose", "my password reminder is the dog"],
    ["password manager", "prefers a password manager"],
    ["secret santa", "secret santa planning for the team"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("ordinary text and look-alike numbers are left alone", () => {
  const misses: Array<[string, string]> = [
    ["plain sentence", "I prefer tea over coffee in the morning."],
    ["order number failing luhn", "order 4111111111111112 shipped today"],
    ["sixteen-digit non-card", "reference 1234567890123456 noted"],
    ["eighteen-digit order number", "order 123456789012345678 confirmed"],
    ["year", "The year 2024 was great; see you in 1999."],
    ["short digit runs", "call me at 415-555-2671 after noon"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});
