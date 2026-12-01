/**
 * A coarse gate that keeps obvious secrets and identifiers out of long-term
 * memory. Memory is extracted from chat and shown back later, so a leaked token
 * or card number would persist and resurface; it is better to drop a borderline
 * memory than to store a credential. The self-evident token shapes mirror the
 * value-level patterns in `modules/mcp/security.ts`; the keyword, card, and
 * identity-card checks are tightened so ordinary notes are not dropped.
 */

/** Self-evident token-, key-, and secret-shaped substrings. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // Authorization bearer tokens.
  /Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  // OpenAI-style keys, including the hyphenated `sk-proj-`/`sk-ant-` variants.
  /\bsk-[A-Za-z0-9-]{16,}\b/,
  // GitHub personal access / OAuth tokens.
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  // JSON Web Tokens.
  /\beyJ[A-Za-z0-9._-]{10,}/,
  // AWS access key ids.
  /\bAKIA[0-9A-Z]{16}\b/,
  // PEM private-key headers.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
];

/**
 * The credential words. `key` is only recognized as part of `api key`, never on
 * its own, so ordinary keys (`cache_key=…`) are not swept up.
 */
const CREDENTIAL_KEYWORD_ASCII =
  "(?:client[_-]?secret|api[\\s_-]?key|(?:access|refresh|api)[_-]?token|password|passwd|pwd|secret|credential|token)";
const OPERATOR = "(?::=|==|[=:：])";
// Opening/closing wraps (quotes, backticks, markdown stars) around a key.
const WRAP = "[\"'`*]*";
// After the operator a value may start with quotes/spaces; then its first token.
const VALUE_LEAD = "[\\s\"'`]*";
const VALUE_TOKEN = "[^\\s\"'`]+";
// What may follow the keyword before the operator: a separator-led tail
// (`_key`, `-token`) or a camelCase tail (`Key`, `AccessKey`, `Value`). The
// regex is case-insensitive, so the camelCase branch is permissive here and the
// capital-start requirement is enforced case-sensitively in `hasValidKeyTail`.
const KEYWORD_TAIL = "(?:[_.-][A-Za-z0-9_.-]*|[A-Za-z][A-Za-z0-9]*)?";

/**
 * A credential keyword assigned a value with an operator — `=`, `:`, `：`, `:=`,
 * or `==`. The keyword may be wrapped in quotes/backticks/asterisks and embedded
 * in an env-style or JSON identifier (`DB_PASSWORD=…`, `OPENAI_API_KEY=…`,
 * `{"api_key":"…"}`). The prefix is open, and the keyword is followed directly by
 * the tail (no `s?` here: the regex is `i`-flagged, so a `s?` would swallow the
 * capital `S` of a `Secret` tail and leave an invalid-looking `ecret`; the plural
 * `s` is instead handled inside `hasValidKeyTail`). Only an empty, separator-led,
 * or camelCase tail counts, so `Secretary:`/`Tokenizer=` are not keys. Group 1 is
 * the whole key, group 2 the keyword, group 3 the tail, group 4 the value's first
 * token.
 */
const ASCII_OPERATOR_ASSIGNMENT = new RegExp(
  `${WRAP}([A-Za-z0-9_.-]*?(${CREDENTIAL_KEYWORD_ASCII})(${KEYWORD_TAIL}))${WRAP}\\s*${OPERATOR}${VALUE_LEAD}(${VALUE_TOKEN})`,
  "giu",
);
const CJK_OPERATOR_ASSIGNMENT = new RegExp(
  `(密码|密钥|口令)${WRAP}\\s*${OPERATOR}${VALUE_LEAD}(${VALUE_TOKEN})`,
  "gu",
);

// Key names whose purpose is management/workflow, not a stored secret.
const NON_SECRET_KEY_SUFFIX = /(?:[_-]manager|_flow|_policy|_reminder)$/i;

/**
 * Whether the characters between the keyword and the operator form a real key
 * boundary. A single lowercase plural `s` is stripped first (case-sensitively,
 * so `passwords=`/`secrets=`/`api_tokens=` still fire). An empty or separator-led
 * tail (`_key`, `-token`) always qualifies; an alphabetic (camelCase) tail
 * qualifies only when it starts with an uppercase ASCII letter, checked
 * case-sensitively here because the regex itself is case-insensitive. So
 * `secretAccessKey=` and `tokenSecret=` are keys while `Secretary:` and
 * `tokenizer=` (lowercase tails) are not.
 */
function hasValidKeyTail(tail: string): boolean {
  const rest = tail.replace(/^s/, "");
  if (rest.length === 0) return true;
  const first = rest[0]!;
  if (first === "_" || first === "-" || first === ".") return true;
  return first >= "A" && first <= "Z";
}

/**
 * A credential keyword joined to its value by the prose words `is` / `是` / `为`.
 * The value must be a six-or-more character ASCII run that carries a digit or
 * one of `!@#$%^&*+=~`; sentence punctuation and hyphens do not count, so "my
 * password is hunter22" and "密码是hunter22" fire, but "my password is stored.",
 * "my password is self-hosted", "The secret is 3 eggs", "密码是6位数字", and
 * "密码是很重要的东西。" do not (the first clause's leading token is too short).
 */
const PROSE_ASSIGNMENT = new RegExp(
  `(?:${CREDENTIAL_KEYWORD_ASCII}s?|密码|密钥|口令)(?:\\s+is\\s+|\\s*[是为]\\s*)(?=[!-~]*[\\d!@#$%^&*+=~])[!-~]{6,}`,
  "iu",
);

/** The value's first token, stripped of wrapping punctuation for classifying. */
function valueCore(raw: string): string {
  return raw.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}]+$/u, "");
}

/**
 * Whether an operator assignment's value is secret-shaped: the key is not a
 * management/workflow name, the value is at least six characters, and it is
 * neither a bare count (digits-only for a token) nor an ordinary word
 * (letters-only unless the keyword is a password synonym).
 */
function isSecretOperatorValue(input: {
  key: string;
  keyword: string;
  value: string;
}): boolean {
  if (NON_SECRET_KEY_SUFFIX.test(input.key)) return false;
  const core = valueCore(input.value);
  if ([...core].length < 6) return false;
  const normalized = input.keyword.toLowerCase().replace(/[\s_-]/g, "");
  const isToken = normalized.includes("token");
  const allowsWordValue =
    normalized === "password" ||
    normalized === "passwd" ||
    normalized === "pwd" ||
    input.keyword === "密码" ||
    input.keyword === "口令";
  if (isToken && /^\d+$/.test(core)) return false;
  if (!allowsWordValue && /^\p{L}+$/u.test(core)) return false;
  return true;
}

function containsOperatorCredential(text: string): boolean {
  ASCII_OPERATOR_ASSIGNMENT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ASCII_OPERATOR_ASSIGNMENT.exec(text)) !== null) {
    if (!hasValidKeyTail(match[3]!)) continue;
    if (
      isSecretOperatorValue({
        key: match[1]!,
        keyword: match[2]!,
        value: match[4]!,
      })
    ) {
      return true;
    }
  }
  CJK_OPERATOR_ASSIGNMENT.lastIndex = 0;
  while ((match = CJK_OPERATOR_ASSIGNMENT.exec(text)) !== null) {
    if (
      isSecretOperatorValue({
        key: match[1]!,
        keyword: match[1]!,
        value: match[2]!,
      })
    ) {
      return true;
    }
  }
  return false;
}

/** Luhn checksum, so only plausible payment card numbers are rejected. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = digits.charCodeAt(i) - 48;
    if (value < 0 || value > 9) return false;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * A 13-19 digit run (spaces or single hyphens allowed between digits) that
 * passes the Luhn check — a payment card number. A same-length number that
 * fails Luhn, such as an order number, is left alone.
 */
function containsCardNumber(text: string): boolean {
  const candidate = /\d(?:[ -]?\d){12,18}/g;
  let match: RegExpExecArray | null;
  while ((match = candidate.exec(text)) !== null) {
    const digits = match[0].replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

// GB 11643-1999 weights and check-code table for the 18th (check) digit.
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CODES = "10X98765432";

function isPlausibleBirthDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day >= 1 && day <= daysInMonth[month - 1]!;
}

/**
 * A mainland China resident identity card number: 18 characters whose middle
 * eight are a real YYYYMMDD birth date and whose final character is the correct
 * GB 11643 check digit. An arbitrary 18-digit number (an order id, say) fails
 * one of those and is not treated as sensitive.
 */
function isChinaResidentId(value: string): boolean {
  const year = Number(value.slice(6, 10));
  const month = Number(value.slice(10, 12));
  const day = Number(value.slice(12, 14));
  if (!isPlausibleBirthDate(year, month, day)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += (value.charCodeAt(i) - 48) * ID_WEIGHTS[i]!;
  }
  return value[17]!.toUpperCase() === ID_CHECK_CODES[sum % 11];
}

function containsChinaResidentId(text: string): boolean {
  const candidate = /(?<!\d)\d{17}[\dXx](?!\d)/g;
  let match: RegExpExecArray | null;
  while ((match = candidate.exec(text)) !== null) {
    if (isChinaResidentId(match[0])) return true;
  }
  return false;
}

/** True when the text holds a credential or sensitive identifier. */
export function containsSensitiveContent(text: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (containsOperatorCredential(text)) return true;
  if (PROSE_ASSIGNMENT.test(text)) return true;
  if (containsCardNumber(text)) return true;
  return containsChinaResidentId(text);
}
