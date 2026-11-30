import { expect, test } from "vitest";
import { containsSensitiveContent } from "./sensitive";

test("each secret or identifier class is caught", () => {
  const hits: Array<[string, string]> = [
    ["bearer token", "Authorization: Bearer abcdef0123456789ABCDEF"],
    ["named secret", 'api_key="s3cr3tValueGoesHere"'],
    ["sk- hyphenated key", "my key is sk-proj-abcdef0123456789ABCDEFGH"],
    ["github token", "token ghp_abcdefghijklmnopqrstuvwxyz0123"],
    ["jwt", "jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"],
    ["aws access key", "AKIAIOSFODNN7EXAMPLE"],
    ["pem header", "-----BEGIN RSA PRIVATE KEY-----"],
    ["luhn-valid card", "card 4111111111111111 on file"],
    ["china resident id", "id 11010119900307431X"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }
});

test("ordinary text and look-alike numbers are left alone", () => {
  const misses: Array<[string, string]> = [
    ["plain sentence", "I prefer tea over coffee in the morning."],
    ["order number failing luhn", "order 4111111111111112 shipped today"],
    ["sixteen-digit non-card", "reference 1234567890123456 noted"],
    ["year", "The year 2024 was great; see you in 1999."],
    ["short digit runs", "call me at 415-555-2671 after noon"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});
