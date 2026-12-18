export {
  buildOnScreenPrompt,
  type OnScreenPromptInput,
  type OnScreenSidePanelContext,
  type ViewingContext,
} from "./prompt";

export {
  READ_CURRENT_PAGE_TOOL_DESCRIPTION,
  onScreenContextAgentToolDefs,
  readCurrentPageAgentTool,
  readCurrentPageInputSchema,
  type ReadCurrentPageInput,
} from "./agent-tool-defs";

export {
  formatPageFailure,
  formatPageResult,
  formatReadLimitReached,
  remainingReads,
  summarizePageReadOutput,
  type PageReadSummary,
  type PageResultPage,
} from "./result";
