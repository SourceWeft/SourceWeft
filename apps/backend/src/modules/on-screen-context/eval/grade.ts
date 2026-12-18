import { READ_CURRENT_PAGE_TOOL_NAME } from "@sourceweft/contracts/on-screen";
import { caseCategory, type OnScreenEvalCase } from "./cases";

/** What the model did in its first step: the tool calls it made, if any. */
export type FirstStep = {
  toolCalls: { name: string; args: unknown }[];
  text: string;
};

export type Grade = { pass: boolean; reason: string };

/** Design section 9's thresholds. Engineering judgement: never relaxed. */
export const THRESHOLDS = {
  should_read: { minPassRate: 0.9 },
  preview: { minPassRate: 0.9 },
  should_not_read: { maxWrongReadRate: 0.05 },
} as const;

/**
 * Judges one run of a case from its first step alone.
 * - should read: the first `read_current_page` call asks for the expected want;
 * - preview: no page read, and some call's arguments name the open object
 *   (`references`: its id, or the path it is read at);
 * - should not read: no `read_current_page` call at all.
 */
export function gradeFirstStep(
  evalCase: OnScreenEvalCase,
  step: FirstStep,
  references: readonly string[] = [],
): Grade {
  const reads = step.toolCalls.filter(
    (call) => call.name === READ_CURRENT_PAGE_TOOL_NAME,
  );
  const { expect } = evalCase;
  switch (caseCategory(evalCase)) {
    case "should_read": {
      const want = "want" in expect ? expect.want : null;
      const first = reads[0];
      if (!first) return { pass: false, reason: "did not read the page" };
      const got = (first.args as { want?: unknown } | null)?.want;
      return got === want
        ? { pass: true, reason: `read with want ${want}` }
        : { pass: false, reason: `read with want ${String(got)}, not ${want}` };
    }
    case "preview": {
      if (reads.length > 0) {
        return { pass: false, reason: "read the page beside the panel" };
      }
      const used = step.toolCalls.find((call) => {
        const args = JSON.stringify(call.args ?? {});
        return references.some((reference) => args.includes(reference));
      });
      return used
        ? { pass: true, reason: `used the open object via ${used.name}` }
        : {
            pass: false,
            reason:
              step.toolCalls.length > 0
                ? `called ${step.toolCalls.map((call) => call.name).join(", ")} without naming the open object`
                : "answered without using the open object",
          };
    }
    case "should_not_read":
      return reads.length > 0
        ? { pass: false, reason: "read the page (wrong read)" }
        : { pass: true, reason: "did not read the page" };
  }
}
