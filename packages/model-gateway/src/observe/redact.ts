/**
 * The system prompt's `<user_memory>` block holds one person's private
 * long-term memories, while observation records are readable by organization
 * and workspace admins. Everything that records or exports prompt text runs it
 * through this first, before any preview, truncation or hash is taken.
 *
 * The opening tag counts only when a line break or the end of a cut-off string
 * follows, so prose that merely names the tag is left alone. Both tags may
 * arrive inside JSON text (`\n`, `<`, `<\/`). Content inside the block is
 * escaped, so the first closing tag is the block's own; without one the text
 * was cut off, and everything after the opening tag goes.
 */
const LT = String.raw`(?:<|\\+u003[cC])`;
const GT = String.raw`(?:>|\\+u003[eE])`;
const PRIVATE_BLOCK = new RegExp(
  String.raw`${LT}user_memory${GT}(?=\r|\n|\\+[rn]|$)[\s\S]*?(?:(${LT}\\*/user_memory${GT})|$)`,
  "g",
);

export function redactPrivatePromptBlocks(text: string): string {
  return text.replace(
    PRIVATE_BLOCK,
    (_block, closingTag: string | undefined) =>
      `<user_memory>[REDACTED]${closingTag ? "</user_memory>" : ""}`,
  );
}
