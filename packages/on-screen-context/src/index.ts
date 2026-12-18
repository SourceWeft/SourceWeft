export {
  buildOnScreenPrompt,
  type OnScreenPromptInput,
  type OnScreenSidePanelContext,
  type ViewingContext,
} from "./prompt";

export {
  onScreenContextAgentToolDefs,
  readCurrentPageAgentTool,
  readCurrentPageInputSchema,
  type ReadCurrentPageInput,
} from "./agent-tool-defs";

export {
  formatPageFailure,
  formatPageResult,
  remainingReads,
  type PageResultPage,
} from "./result";
