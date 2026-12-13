/** Handing one capture to the framed app and hearing what became of it. */
export type Delivery = {
  status: "pending" | "sent" | "done" | "rejected" | "timeout";
  id: string;
  reason?: string;
};

export type WebEvent =
  | { type: "listening"; listening: boolean }
  | { type: "result"; id: string; accepted: boolean; reason?: string }
  | { type: "request"; action: "read" | "screenshot" }
  | { type: "connect-browser" };

export type DeliveryEvent =
  | Exclude<WebEvent, { type: "request" } | { type: "connect-browser" }>
  | { type: "timeout" };

export function nextDelivery(
  delivery: Delivery,
  event: DeliveryEvent,
): Delivery {
  const { id, status } = delivery;
  if (event.type === "listening") {
    return status === "pending" && event.listening
      ? { status: "sent", id }
      : delivery;
  }
  if (status !== "sent") return delivery;
  if (event.type === "timeout") return { status: "timeout", id };
  if (event.id !== id) return delivery;
  return event.accepted
    ? { status: "done", id }
    : { status: "rejected", id, reason: event.reason };
}

/** A message from the framed app, or null for anything else. */
export function readWebMessage(
  message: { origin: string; source: unknown; data: unknown },
  expected: { origin: string; frame: unknown },
): WebEvent | null {
  if (
    message.origin !== expected.origin ||
    message.source !== expected.frame ||
    typeof message.data !== "object" ||
    message.data === null
  ) {
    return null;
  }
  const data = message.data as Record<string, unknown>;
  if (data.version !== 1) return null;
  if (
    data.type === "sourceweft:capture-request" &&
    (data.action === "read" || data.action === "screenshot")
  ) {
    return { type: "request", action: data.action };
  }
  if (data.type === "sourceweft:browser-connect") {
    return { type: "connect-browser" };
  }
  if (
    data.type === "sourceweft:capture-listen" &&
    typeof data.listening === "boolean"
  ) {
    return { type: "listening", listening: data.listening };
  }
  if (
    data.type === "sourceweft:capture-result" &&
    typeof data.id === "string" &&
    typeof data.accepted === "boolean"
  ) {
    return {
      type: "result",
      id: data.id,
      accepted: data.accepted,
      ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
    };
  }
  return null;
}
