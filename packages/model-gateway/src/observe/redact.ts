/**
 * The system prompt's `<user_memory>` block holds one person's private
 * long-term memories, while observation records are readable by organization
 * and workspace admins. Everything that records or exports prompt text runs it
 * through this first, before any preview, truncation or hash is taken.
 *
 * The opening tag counts only when a line break or the end of a cut-off string
 * follows, so prose that merely names the tag is left alone. Both tags may
 * arrive inside JSON text (`\n`, unicode-escaped angle brackets, `<\/`).
 * Content inside the block is escaped, so the first closing tag is the block's
 * own; without one the text was cut off, and everything after the opening tag
 * goes.
 *
 * This runs over whole, untrusted payloads, so every backslash quantifier is
 * bounded (an unbounded one backtracks quadratically over a long run). Eight
 * covers JSON nested four deep.
 */
const LT = String.raw`(?:<|\\{1,8}u003[cC])`;
const GT = String.raw`(?:>|\\{1,8}u003[eE])`;
const PRIVATE_BLOCK = new RegExp(
  String.raw`${LT}user_memory${GT}(?=\r|\n|\\{1,8}[rn]|$)[\s\S]*?(?:(${LT}\\{0,8}/user_memory${GT})|$)`,
  "g",
);

export function redactPrivatePromptBlocks(text: string): string {
  if (!text.includes("user_memory")) return text;
  return text.replace(
    PRIVATE_BLOCK,
    (_block, closingTag: string | undefined) =>
      `<user_memory>[REDACTED]${closingTag ? "</user_memory>" : ""}`,
  );
}
