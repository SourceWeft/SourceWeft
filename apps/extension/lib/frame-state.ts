/** What the side panel shows around the framed web app. */
export type FrameState = "loading" | "ready" | "offline" | "failed";

export type FrameEvent = "load" | "ready" | "timeout" | "offline" | "online";

export function nextFrameState(
  state: FrameState,
  event: FrameEvent,
): FrameState {
  switch (event) {
    case "load":
    case "online":
      return "loading";
    case "ready":
      return "ready";
    case "offline":
      // An app that is already up keeps what it shows.
      return state === "ready" ? "ready" : "offline";
    case "timeout":
      return state === "loading" ? "failed" : state;
  }
}

/**
 * Whether a window message is the framed app saying it runs. The frame's own
 * `load` event also fires for error pages, so only this message counts.
 */
export function isReadyMessage(
  message: { origin: string; source: unknown; data: unknown },
  expected: { origin: string; frame: unknown },
): boolean {
  return (
    message.origin === expected.origin &&
    message.source === expected.frame &&
    typeof message.data === "object" &&
    message.data !== null &&
    (message.data as { type?: unknown }).type === "sourceweft:ready"
  );
}
