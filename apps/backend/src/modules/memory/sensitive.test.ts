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

test("a credential keyword fires with an operator assignment, incl. quoted keys and env names", () => {
  const hits: Array<[string, string]> = [
    ["named secret, quoted", 'api_key="s3cr3tValueGoesHere"'],
    ["equals", "password=hunter22"],
    ["colon", "password: hunter22"],
    ["token equals", "access_token=abcdef123456"],
    // Quoted JSON / dict keys.
    ["json key, no space", '"password":"hunter22"'],
    ["json key, spaced", '"password": "hunter22"'],
    ["json object", '{"api_key":"abc123def456"}'],
    ["json access token", '"access_token": "abc123def456"'],
    ["single-quoted dict", "'password': 'hunter22'"],
    ["client secret key", '"client_secret":"abc123def456"'],
    // Extra operators and plurals.
    ["walrus operator", "password:=hunter22"],
    ["double equals", "password==hunter22"],
    ["plural tokens", "api_tokens=abcdef123456"],
    // Env-style names.
    ["db password", "DB_PASSWORD=hunter22"],
    ["foo secret", "FOO_SECRET=abc123def456"],
    ["openai api key", "OPENAI_API_KEY=abc123def456"],
    ["github token", "GITHUB_TOKEN=abc123def456"],
    ["aws secret access key", "AWS_SECRET_ACCESS_KEY=abc123def456"],
    ["secret key", "SECRET_KEY=abc123def456"],
    ["api key with space", "api key: abc123def456"],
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

test("the prose forms is/是/为 require a digit or symbol in the value", () => {
  const hits: Array<[string, string]> = [
    ["english is with digits", "my password is hunter22"],
    ["chinese 是 with digits", "密码是hunter22"],
    ["chinese fullwidth colon", "密码：hunter22"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  const misses: Array<[string, string]> = [
    ["plain words after is", "my password is stored in a manager"],
    ["token is expired", "the token is expired today"],
    ["secret is a hobby", "my secret is baking bread"],
    ["chinese prose", "密码是很重要的东西需要保管好"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("the prose forms require a six-character value, not a short count", () => {
  const misses: Array<[string, string]> = [
    ["eggs count", "The secret is 3 eggs in the batter"],
    ["percent", "The secret is 80% preparation"],
    ["number one", "Our secret is #1 customer service"],
    ["characters long", "My password is 16 characters long"],
    ["weeks old", "The token is 2 weeks old"],
    ["chinese digit count", "密码是6位数字"],
    ["chinese bit length", "密钥为2048位"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }

  const hits: Array<[string, string]> = [
    ["english six-plus", "my password is hunter22"],
    ["chinese six-plus", "密码是hunter22"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }
});

test("camelCase credential key tails fire; ordinary camelCase words do not", () => {
  const hits: Array<[string, string]> = [
    ["secret access key", 'secretAccessKey: "wJalrXUtnFEMIK7MDENGbPxRfiCY"'],
    ["secret key", "secretKey=abc123def456"],
    ["client secret key", "clientSecretKey: abc123def456"],
    ["refresh token value", "refreshTokenValue=abc123def456"],
    ["password confirm", "passwordConfirm=hunter22"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  const misses: Array<[string, string]> = [
    ["secretary", "Secretary: Margaret"],
    ["tokenizer lowercase tail", "tokenizer=cl100k_base"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("a capitalized Secret/String tail is a key, not a swallowed plural", () => {
  const hits: Array<[string, string]> = [
    ["api key secret", 'apiKeySecret: "abc123def456"'],
    ["access token secret", 'accessTokenSecret: "abc123def456"'],
    ["token secret", "tokenSecret=abc123def456"],
    ["token secret capitalized", "TokenSecret=abc123def456"],
    ["password secret", "passwordSecret=abc123def456"],
    ["credential secret", "CredentialSecret=abc123def456"],
    ["secret string", "secretString=abc123def456"],
    ["secret string json", '"SecretString": "abc123def456"'],
    // Real plurals must still fire now that `s?` is gone from the regex.
    ["plural api tokens", "api_tokens=abcdef123456"],
    ["plural passwords", "passwords: hunter22"],
    ["plural secrets", "secrets=abc123def456"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  // Lowercase glued tails stay quiet even with a secret-shaped value.
  const misses: Array<[string, string]> = [
    ["secretary value", "Secretary=abc123def456"],
    ["secretariat value", "secretariat=abc123def456"],
    ["tokenizer value", "tokenizer=abc123def456"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("a keyword glued to a longer word is not a credential key", () => {
  const hits: Array<[string, string]> = [
    // The prefix stays open: an env name glued to the keyword still fires.
    ["glued env prefix", "PGPASSWORD=hunter22"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  const misses: Array<[string, string]> = [
    ["secretary", "Secretary: Margaret"],
    ["secretariat", "Our secretariat: Geneva office"],
    ["tokenizer colon", "Tokenizer: tiktoken"],
    ["tokenizer equals", "tokenizer=cl100k_base"],
    ["tokenization", "Uses tokenization: byte-level"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("an operator value must look like a secret, not a plain word or number", () => {
  const misses: Array<[string, string]> = [
    ["token digits are a count", "max_tokens=128000"],
    ["tokens word value", "Tokens: counted per request"],
    ["design tokens", "design tokens: Tailwind theme"],
    ["credentials word value", "Credentials: Bachelor of Science"],
    ["password manager key", "password-manager: Bitwarden"],
    ["password reset flow key", "password_reset_flow: emails a link"],
  ];
  for (const [label, sample] of misses) {
    expect(containsSensitiveContent(sample), label).toBe(false);
  }
});

test("prose values need a digit or symbol, not sentence punctuation", () => {
  const hits: Array<[string, string]> = [
    ["english with digits", "my password is hunter22"],
    ["chinese with digits", "密码是hunter22"],
  ];
  for (const [label, sample] of hits) {
    expect(containsSensitiveContent(sample), label).toBe(true);
  }

  const misses: Array<[string, string]> = [
    ["period only", "my password is stored."],
    ["token expired period", "The token is expired."],
    ["comma clause", "My password is stored, not memorised"],
    ["chinese period", "密码是很重要的东西。"],
    ["chinese comma clause", "密码是很重要的东西，需要保管好。"],
    ["hyphenated word", "my password is self-hosted"],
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
