/**
 * The redaction every record of prompt text runs through. It lives in the
 * gateway package because the gateway cuts its own previews; this is the door
 * the rest of the backend reaches it by. It makes no model call.
 */
export {
  redactPrivateToolResult,
  redactPrivatePromptBlocks,
} from "@sourceweft/model-gateway";
