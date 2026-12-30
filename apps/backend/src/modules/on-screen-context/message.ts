import {
  CURRENT_PAGE_WANT_KINDS,
  onScreenSchema,
  type CurrentPageWant,
  type OnScreen,
} from "@sourceweft/contracts/on-screen";
import { z } from "zod";
import { toObjectRecord } from "../../shared/records";

/** The on-screen facts a user message was sent with, if it has any. */
export function onScreenFromMessage(metadata: unknown): OnScreen | null {
  const parsed = onScreenSchema.safeParse(toObjectRecord(metadata)?.onScreen);
  return parsed.success ? parsed.data : null;
}

const pageReadBindingSchema = z.object({
  bound: z.boolean(),
  wants: z.array(z.enum(CURRENT_PAGE_WANT_KINDS)),
});

/**
 * Whether `read_current_page` was bound for the generation an assistant
 * message records (`currentPageRead`), so a resume binds the paused tool again.
 */
export function pageReadBindingFromMessage(
  metadata: unknown,
): { bound: boolean; wants: CurrentPageWant[] } | null {
  const parsed = pageReadBindingSchema.safeParse(
    toObjectRecord(metadata)?.currentPageRead,
  );
  return parsed.success ? parsed.data : null;
}
