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
 * its own, so ordinary keys (`cache_key=…`) are not swept up. The ASCII words
 * get an identifier/word boundary; the CJK words do not (there is no `\b`
 * between two non-word CJK characters).
 */
const CREDENTIAL_KEYWORD_ASCII =
  "(?:client[_-]?secret|api[\\s_-]?keys?|(?:access|refresh|api)[_-]?tokens?|password|passwd|secret|credential|tokens?)";
const CREDENTIAL_KEYWORD_CJK = "(?:密码|密钥|口令)";
const CREDENTIAL_KEYWORD = `(?:${CREDENTIAL_KEYWORD_ASCII}|${CREDENTIAL_KEYWORD_CJK})`;

/**
 * A credential keyword assigned a value with an operator — `=`, `:`, `：`, `:=`,
 * or `==`. The keyword may be wrapped in quotes/backticks/asterisks and embedded
 * in an env-style or JSON identifier, so this fires on `password=hunter22`,
 * `"password": "hunter22"`, `{"api_key":"abc123def456"}`, `DB_PASSWORD=…`, and
 * `OPENAI_API_KEY=…`. The value is six or more non-space characters (a leading
 * quote is skipped).
 */
const CREDENTIAL_OPERATOR_ASSIGNMENT = new RegExp(
  `["'\`*]*[A-Za-z0-9_.-]*${CREDENTIAL_KEYWORD}[A-Za-z0-9_.-]*["'\`*]*\\s*(?::=|==|[=:：])[\\s"'\`]*\\S{6,}`,
  "i",
);

/**
 * A credential keyword joined to its value by the prose words `is` / `是` / `为`.
 * To avoid dropping ordinary sentences, the value must contain a digit or a
 * symbol (any non-letter, non-space character): "my password is hunter22" and
 * "密码是hunter22" fire, but "my password is stored in a manager", "the token is
 * expired today", and "密码是很重要的东西需要保管好" do not.
 */
const CREDENTIAL_PROSE_ASSIGNMENT = new RegExp(
  `(?:\\b${CREDENTIAL_KEYWORD_ASCII}|${CREDENTIAL_KEYWORD_CJK})(?:\\s+is\\s+|\\s*[是为]\\s*)(?=\\S*[^\\p{L}\\s])\\S{6,}`,
  "iu",
);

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
  if (CREDENTIAL_OPERATOR_ASSIGNMENT.test(text)) return true;
  if (CREDENTIAL_PROSE_ASSIGNMENT.test(text)) return true;
  if (containsCardNumber(text)) return true;
  return containsChinaResidentId(text);
}
