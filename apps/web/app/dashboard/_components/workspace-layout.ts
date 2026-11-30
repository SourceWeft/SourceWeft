/** The narrowest chat canvas a docked panel may leave behind. */
export const MIN_CHAT_WIDTH = 640;
export const RAIL_WIDTH = 56;
export const CONVERSATION_WIDTH = 280;
export const CONVERSATION_PREFERENCE_KEY = "sourceweft:conversations-expanded";

// Server HTML is painted before the container can be measured, so CSS media
// queries stand in for `resolveWorkspaceLayout` until then. Tailwind needs the
// literal widths: 768 is where the rail starts, 976 where the list docks
// (RAIL_WIDTH + CONVERSATION_WIDTH + MIN_CHAT_WIDTH).
export const UNMEASURED_RAIL_CLASS = "hidden min-[768px]:contents";
export const UNMEASURED_CONVERSATIONS_CLASS =
  "hidden min-[976px]:contents [[data-conversations-collapsed]_&]:!hidden";
/** Marks a saved collapse on <html> while the server HTML is still parsing. */
export const CONVERSATION_PREFERENCE_SCRIPT = `try{if(localStorage.getItem("${CONVERSATION_PREFERENCE_KEY}")==="false")document.documentElement.setAttribute("data-conversations-collapsed","")}catch(e){}`;

/** All sizes describe the WebView content area in CSS pixels. */
export function resolveWorkspaceLayout(
  width: number,
  conversationPreference = true,
  desktopTitlebar = false,
  conversationRoute = true,
) {
  const mode = width >= 1440 ? "wide" : width >= 1120 ? "standard" : "compact";
  // PC widths keep the navigation rail on every route; phones use
  // the drawer instead.
  const railWidth = width >= 768 ? RAIL_WIDTH : 0;
  // Keep the menu readable while preserving enough room for the chat canvas.
  const conversationWidth = CONVERSATION_WIDTH;
  // The conversation list belongs to the chat pages only. There it docks
  // while the chat keeps its minimum width; narrower PC windows slide it out
  // over the chat instead.
  const canDockConversations =
    conversationRoute &&
    railWidth > 0 &&
    width - railWidth - conversationWidth >= MIN_CHAT_WIDTH;
  const conversationsDocked = canDockConversations && conversationPreference;
  const contentWidth = Math.max(
    0,
    width - railWidth - (conversationsDocked ? conversationWidth : 0),
  );
  return {
    mode,
    conversationRoute,
    conversationWidth,
    railWidth,
    // The macOS traffic lights sit over the rail and spill a little past it.
    titlebarInset: desktopTitlebar && !conversationsDocked,
    canDockConversations,
    conversationsDocked,
    contentWidth,
    canDockHub: mode === "wide" && contentWidth - 360 >= MIN_CHAT_WIDTH,
    canDockPreview: mode === "wide" && contentWidth - 480 >= MIN_CHAT_WIDTH,
    previewWidth: Math.min(640, Math.max(0, contentWidth - MIN_CHAT_WIDTH)),
  } as const;
}
