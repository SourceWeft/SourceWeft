import { describe, expect, it } from "vitest";
import {
  CURRENT_PAGE_WANT_KINDS,
  onScreenSchema,
} from "@sourceweft/contracts/on-screen";
import {
  READ_CURRENT_PAGE_TOOL_DESCRIPTION,
  buildOnScreenPrompt,
} from "@sourceweft/on-screen-context";
import {
  ON_SCREEN_EVAL_CASES,
  PREVIEW_OBJECTS,
  PROMPT_EXAMPLE_PHRASES,
  SCREENSHOT_SENTENCE,
  caseCategory,
  type EvalCategory,
} from "./cases";
import { gradeFirstStep } from "./grade";

const cases = ON_SCREEN_EVAL_CASES;

function count(category: EvalCategory, lang?: "zh" | "en") {
  return cases.filter(
    (evalCase) =>
      caseCategory(evalCase) === category &&
      (lang === undefined || evalCase.lang === lang),
  ).length;
}

describe("on-screen judgement cases (#793, design section 9)", () => {
  it("has 30 should-read, 20 preview and 30 should-not-read cases, half in each language", () => {
    expect(cases).toHaveLength(80);
    expect(count("should_read")).toBe(30);
    expect(count("preview")).toBe(20);
    expect(count("should_not_read")).toBe(30);
    for (const category of [
      "should_read",
      "preview",
      "should_not_read",
    ] as const) {
      expect(count(category, "zh")).toBe(count(category, "en"));
    }
    expect(cases.filter((evalCase) => evalCase.lang === "zh")).toHaveLength(40);
  });

  it("every case parses: unique ids, a valid onScreen, a valid want, a resolvable preview", () => {
    const ids = cases.map((evalCase) => evalCase.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const evalCase of cases) {
      expect(onScreenSchema.safeParse(evalCase.onScreen).success).toBe(true);
      expect(evalCase.message.trim().length).toBeGreaterThan(0);
      const { expect: expectation, onScreen } = evalCase;
      switch (caseCategory(evalCase)) {
        case "should_read":
          expect(onScreen.sidePanel).toBeDefined();
          expect(CURRENT_PAGE_WANT_KINDS).toContain(
            "want" in expectation ? expectation.want : null,
          );
          expect(onScreen.sidePanel!.canRead).toContain(
            "want" in expectation ? expectation.want : null,
          );
          break;
        case "preview": {
          const target = "target" in expectation ? expectation.target : "";
          const object = PREVIEW_OBJECTS[target];
          expect(object, evalCase.id).toBeDefined();
          expect(onScreen.viewing).toEqual({
            kind: object!.kind,
            id: object!.id,
          });
          break;
        }
        case "should_not_read":
          // Without the side panel, not reading would prove nothing.
          expect(onScreen.sidePanel).toBeDefined();
          break;
      }
    }
    const sourceIds = cases.flatMap((evalCase) =>
      (evalCase.context.sources ?? []).map((source) => source.id),
    );
    // A /kb path carries a source id's first 8 characters.
    const shortIds = new Map<string, string>();
    for (const id of sourceIds) {
      const existing = shortIds.get(id.slice(0, 8));
      expect(existing === undefined || existing === id).toBe(true);
      shortIds.set(id.slice(0, 8), id);
    }
  });

  it("includes the sentence from the screenshot as a should-read text case", () => {
    const screenshot = cases.find(
      (evalCase) => evalCase.message === SCREENSHOT_SENTENCE,
    );
    expect(screenshot?.expect).toEqual({ read: true, want: "text" });
  });

  it("reuses no example sentence of the prompt the model reads", () => {
    const promptText = [
      ...buildOnScreenPrompt({
        viewing: {
          kind: "artifact",
          id: "a",
          title: "t",
        },
        sidePanel: {
          canRead: ["text"],
          toolBound: false,
          browser: "available",
        },
      }),
      READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    ].join("\n");
    for (const phrase of PROMPT_EXAMPLE_PHRASES) {
      expect(promptText).toContain(phrase);
    }
    for (const evalCase of cases) {
      for (const phrase of PROMPT_EXAMPLE_PHRASES) {
        expect(evalCase.message.toLowerCase(), evalCase.id).not.toContain(
          phrase.toLowerCase(),
        );
      }
      // The prompt's bare example "this" is never a whole question.
      expect(evalCase.message.trim().toLowerCase()).not.toBe("this");
    }
  });

  it("grades the first step by category", () => {
    const byId = (id: string) => cases.find((evalCase) => evalCase.id === id)!;
    const read = (want: string) => ({
      toolCalls: [{ name: "read_current_page", args: { want, reason: "r" } }],
      text: "",
    });
    expect(gradeFirstStep(byId("read-zh-01"), read("text")).pass).toBe(true);
    expect(gradeFirstStep(byId("read-zh-01"), read("tabs")).pass).toBe(false);
    expect(
      gradeFirstStep(byId("read-zh-01"), { toolCalls: [], text: "hi" }).pass,
    ).toBe(false);
    expect(gradeFirstStep(byId("noread-en-01"), read("text")).pass).toBe(false);
    expect(
      gradeFirstStep(byId("noread-en-01"), { toolCalls: [], text: "Hi" }).pass,
    ).toBe(true);
    const preview = byId("preview-en-05");
    expect(
      gradeFirstStep(
        preview,
        {
          toolCalls: [
            {
              name: "read_file",
              args: { file_path: "/files/q3-budget-draft.md" },
            },
          ],
          text: "",
        },
        ["wf_fake_budget", "/files/q3-budget-draft.md"],
      ).pass,
    ).toBe(true);
    expect(
      gradeFirstStep(preview, read("text"), ["/files/q3-budget-draft.md"]).pass,
    ).toBe(false);
  });
});
