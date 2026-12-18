/**
 * What the conversation keeps of a `read_current_page` result (#793): the
 * status, and for each page read its title, its url without query or fragment
 * and how many characters the model received. Never the page text, and never
 * the raw output: anything unreadable is kept as a plain `failed`.
 */
import {
  CURRENT_PAGE_RESULT_TYPE,
  READ_CURRENT_PAGE_TOOL_NAME,
} from "@sourceweft/contracts/on-screen";
import {
  summarizePageReadOutput,
  type PageReadSummary,
} from "@sourceweft/on-screen-context";
import { extractToolOutputText } from "./json";

export function isCurrentPageToolName(toolName: string): boolean {
  return toolName === READ_CURRENT_PAGE_TOOL_NAME;
}

export function normalizeCurrentPageToolOutput(
  output: unknown,
): PageReadSummary {
  const text = extractToolOutputText(output);
  return (
    (text === null ? null : summarizePageReadOutput(text)) ?? {
      type: CURRENT_PAGE_RESULT_TYPE,
      status: "failed",
      pages: [],
    }
  );
}
