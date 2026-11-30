/**
 * A coarse gate that keeps obvious secrets and identifiers out of long-term
 * memory. Memory is extracted from chat and shown back later, so a leaked token
 * or card number would persist and resurface; it is better to drop a borderline
 * memory than to store a credential. The checks are deliberately broad and
 * mirror the value-level patterns in `modules/mcp/security.ts`, with the extra
 * identifier shapes this feature calls out.
 */

/** Token-, key-, and secret-shaped substrings. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // Authorization bearer tokens.
  /Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  // `access_token=`, `refresh-token: `, `api token "..."`.
  /\b(?:access|refresh|api)[_-]?tokens?["'=:\s]+[A-Za-z0-9._~+/-]{8,}/i,
  // Named secrets assigned a value.
  /\b(?:client[_-]?secret|password|api[_-]?key|secret|credential)["'=:\s]+\S{6,}/i,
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
  // Mainland China resident identity card numbers (18 chars, trailing check
  // digit may be X).
  /\b\d{17}[0-9Xx]\b/,
];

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

/** True when the text holds a credential or sensitive identifier. */
export function containsSensitiveContent(text: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return containsCardNumber(text);
}
