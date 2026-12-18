import { defineAgentTool } from "@sourceweft/contracts/agent-tools";
import {
  CURRENT_PAGE_WANT_KINDS,
  READ_CURRENT_PAGE_TOOL_NAME,
} from "@sourceweft/contracts/on-screen";
import { z } from "zod";

/**
 * What the model sends when it calls `read_current_page` (#793 PR 2). No url,
 * no tab id, no title: the tool takes only how it wants to read whatever is
 * actually open in the side panel, and why -- the page itself is resolved
 * entirely server-side from the turn's own bound tab (design 5.3). `strictObject`
 * so an attempt to pass a url or tab id is rejected rather than silently
 * ignored.
 */
export const readCurrentPageInputSchema = z.strictObject({
  want: z.enum(CURRENT_PAGE_WANT_KINDS),
  reason: z.string().trim().min(1).max(200),
});
export type ReadCurrentPageInput = z.infer<typeof readCurrentPageInputSchema>;

/**
 * Registered like the read-only browser tools (#810, `browserAgentTool` in
 * `packages/agent-tool-registry/src/registry.ts`): bound per turn by the
 * backend with no runtime instance here, `root_only` so no sub-agent ever
 * receives it, `default: "off"` because it is bound only when the side panel is
 * actually open and eligible (Task 5), and a 10 minute ceiling because the
 * tool's own body pauses on LangGraph `interrupt()` while the person is asked,
 * in the side panel, to allow the read.
 */
export const readCurrentPageAgentTool = defineAgentTool({
  id: "readCurrentPage",
  name: READ_CURRENT_PAGE_TOOL_NAME,
  domain: "browser",
  capabilities: [],
  activation: {
    default: "off",
    userControl: "none",
    skill: {
      declarable: false,
      activates: false,
    },
  },
  defaultPermission: "allow",
  riskLevel: "low",
  executionScope: "root_only",
  executionTimeoutMs: 10 * 60 * 1000,
});

export const onScreenContextAgentToolDefs = [readCurrentPageAgentTool] as const;
