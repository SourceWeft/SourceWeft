import { onScreenSchema, type OnScreen } from "@sourceweft/contracts/on-screen";
import { toObjectRecord } from "../../shared/records";

/** The on-screen facts a user message was sent with, if it has any. */
export function onScreenFromMessage(metadata: unknown): OnScreen | null {
  const parsed = onScreenSchema.safeParse(toObjectRecord(metadata)?.onScreen);
  return parsed.success ? parsed.data : null;
}
