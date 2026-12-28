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
 * What the model is told about `read_current_page`. It names no url, tab or
 * title -- the tool takes none -- and promises no retry: a failure comes back
 * as a status and the model decides what to do next.
 */
export const READ_CURRENT_PAGE_TOOL_DESCRIPTION = `Read the web page open beside the browser extension's side panel, where the user is asking from. Takes no url, tab or title: it reads whatever page the user's question was sent beside.

want: "text" for the page text (a selection, if the user selected text), "tabs" for the tabs the user ticks in the side panel, "screenshot" for an image of the visible part. Ask only for what this turn allows (listed in <side_panel>).
reason: one short sentence shown to the user, saying why you need the page.

Call it first when the user points at what is in front of them (in any language) and there is no clearer referent in the conversation or open in the web app's preview; a /kb source with a similar title is not this page. Do not call it when the message already holds all you need, or when the question is only about a /kb source, file or attachment the user names, or about their own saved material; if they also point at something in front of them that the message does not hold, read the page as well.

The user may decline, or the page may not be readable: you then get a status and a short note instead of content. Do not call it again for the same thing in this turn.`;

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
