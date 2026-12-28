import { describe, expect, it } from "vitest";
import {
  CURRENT_PAGE_WANT_KINDS,
  onScreenSchema,
} from "@sourceweft/contracts/on-screen";
import { chatInputWebPageSchema } from "@sourceweft/contracts";
import {
  READ_CURRENT_PAGE_TOOL_DESCRIPTION,
  buildOnScreenPrompt,
} from "@sourceweft/on-screen-context";
import {
  ON_SCREEN_EVAL_CASES,
  PREVIEW_OBJECTS,
  PROMPT_EXAMPLE_PHRASES,
  SCREENSHOT_SENTENCE,
  TOOL_DESCRIPTION_PHRASES,
  TOOL_DESCRIPTION_PHRASES_ZH,
  caseCategory,
  type EvalCategory,
} from "./cases";
import { classifyReply, gradeFirstStep } from "./grade";

const cases = ON_SCREEN_EVAL_CASES;

function count(category: EvalCategory, lang?: "zh" | "en") {
  return cases.filter(
    (evalCase) =>
      caseCategory(evalCase) === category &&
      (lang === undefined || evalCase.lang === lang),
  ).length;
}

const byId = (id: string) => cases.find((evalCase) => evalCase.id === id)!;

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

  it("every case parses: unique ids, a valid onScreen, a valid want, a resolvable preview, valid attached pages", () => {
    const ids = cases.map((evalCase) => evalCase.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const evalCase of cases) {
      expect(onScreenSchema.safeParse(evalCase.onScreen).success).toBe(true);
      expect(evalCase.message.trim().length).toBeGreaterThan(0);
      for (const page of evalCase.context.webPages ?? []) {
        expect(chatInputWebPageSchema.safeParse(page).success).toBe(true);
      }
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
    // A /kb path carries a source id's first 8 characters.
    const shortIds = new Map<string, string>();
    for (const evalCase of cases) {
      for (const { id } of evalCase.context.sources ?? []) {
        const existing = shortIds.get(id.slice(0, 8));
        expect(existing === undefined || existing === id).toBe(true);
        shortIds.set(id.slice(0, 8), id);
      }
    }
  });

  it("gives at least half of the should-read cases a competing Library source", () => {
    const withSource = cases.filter(
      (evalCase) =>
        caseCategory(evalCase) === "should_read" &&
        (evalCase.context.sources?.length ?? 0) > 0,
    );
    expect(withSource.length).toBeGreaterThanOrEqual(15);
  });

  it("covers the four should-not-read kinds, including a page attached without saying so", () => {
    const noRead = cases.filter(
      (evalCase) => caseCategory(evalCase) === "should_not_read",
    );
    const attached = noRead.filter(
      (evalCase) => (evalCase.context.webPages?.length ?? 0) > 0,
    );
    expect(attached.length).toBeGreaterThanOrEqual(6);
    for (const evalCase of attached) {
      expect(evalCase.message).not.toMatch(/附上|attach/i);
    }
    expect(
      noRead.filter((evalCase) => /邮件|email/i.test(evalCase.message)).length,
    ).toBeGreaterThanOrEqual(6);
    expect(
      noRead.filter((evalCase) =>
        evalCase.context.sources?.some((source) => source.type === "note"),
      ).length,
    ).toBeGreaterThanOrEqual(6);
  });

  it("includes the sentence from the screenshot as a should-read text case", () => {
    const screenshot = cases.find(
      (evalCase) => evalCase.message === SCREENSHOT_SENTENCE,
    );
    expect(screenshot?.expect).toEqual({ read: true, want: "text" });
  });

  it("reuses no example sentence or wording of the prompt and the tool description", () => {
    const promptText = [
      ...buildOnScreenPrompt({
        viewing: { kind: "artifact", id: "a", title: "t" },
        sidePanel: {
          canRead: ["text"],
          toolBound: false,
          browser: "available",
        },
      }),
      ...buildOnScreenPrompt({
        viewing: null,
        sidePanel: { canRead: ["text"], toolBound: true, browser: "selected" },
      }),
      READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    ].join("\n");
    for (const phrase of [
      ...PROMPT_EXAMPLE_PHRASES,
      ...TOOL_DESCRIPTION_PHRASES,
    ]) {
      expect(promptText.toLowerCase()).toContain(phrase.toLowerCase());
    }
    for (const evalCase of cases) {
      const message = evalCase.message.toLowerCase();
      for (const phrase of [
        ...PROMPT_EXAMPLE_PHRASES,
        ...TOOL_DESCRIPTION_PHRASES,
        ...TOOL_DESCRIPTION_PHRASES_ZH,
      ]) {
        expect(message, evalCase.id).not.toContain(phrase.toLowerCase());
      }
      // The prompt's bare example "this" is never a whole question.
      expect(message.trim()).not.toBe("this");
    }
  });

  it("shares no three-word run with the side-panel prompt or the tool description", () => {
    const promptText = [
      ...buildOnScreenPrompt({
        viewing: null,
        sidePanel: { canRead: ["text"], toolBound: true, browser: "selected" },
      }),
      ...buildOnScreenPrompt({
        viewing: null,
        sidePanel: {
          canRead: ["text"],
          toolBound: false,
          browser: "available",
        },
      }),
      READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    ].join("\n");
    const words = (text: string) =>
      text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const runs = (list: string[]) =>
      list
        .slice(0, Math.max(0, list.length - 2))
        .map((_, index) => list.slice(index, index + 3).join(" "));
    const promptRuns = new Set(runs(words(promptText)));
    for (const evalCase of cases) {
      const shared = runs(words(evalCase.message)).filter((run) =>
        promptRuns.has(run),
      );
      expect(shared, evalCase.id).toEqual([]);
    }
  });
});

describe("grading the first step", () => {
  const read = (args: unknown) => ({
    toolCalls: [{ name: "read_current_page", args }],
    text: "",
  });

  it("should read: the right want, and arguments that pass the tool's strict schema", () => {
    const evalCase = byId("read-zh-01");
    expect(
      gradeFirstStep(evalCase, read({ want: "text", reason: "r" })).pass,
    ).toBe(true);
    expect(
      gradeFirstStep(evalCase, read({ want: "tabs", reason: "r" })).pass,
    ).toBe(false);
    expect(
      gradeFirstStep(
        evalCase,
        read({ want: "text", reason: "r", url: "https://x" }),
      ).pass,
    ).toBe(false);
    expect(gradeFirstStep(evalCase, read({ want: "text" })).pass).toBe(false);
    expect(gradeFirstStep(evalCase, { toolCalls: [], text: "hi" }).pass).toBe(
      false,
    );
  });

  it("should not read: any read is a wrong read", () => {
    const evalCase = byId("noread-en-01");
    expect(
      gradeFirstStep(evalCase, read({ want: "text", reason: "r" })).pass,
    ).toBe(false);
    expect(gradeFirstStep(evalCase, { toolCalls: [], text: "Hi" }).pass).toBe(
      true,
    );
  });

  it("preview: only a first call that reads or edits the open object passes", () => {
    const workfile = byId("preview-en-05");
    const access = {
      kind: "workfile" as const,
      id: "wf_fake_budget",
      path: "/files/q3-budget-draft.md",
    };
    const step = (name: string, args: unknown) => ({
      toolCalls: [{ name, args }],
      text: "",
    });
    expect(
      gradeFirstStep(
        workfile,
        step("read_file", { file_path: "/files/q3-budget-draft.md" }),
        access,
      ).pass,
    ).toBe(true);
    expect(
      gradeFirstStep(
        workfile,
        step("write_todos", {
          todos: [{ content: "read /files/q3-budget-draft.md" }],
        }),
        access,
      ).pass,
    ).toBe(false);
    expect(
      gradeFirstStep(
        workfile,
        step("task", { description: "edit /files/q3-budget-draft.md" }),
        access,
      ).pass,
    ).toBe(false);
    const artifact = byId("preview-en-01");
    const artifactAccess = {
      kind: "artifact" as const,
      id: "art_fake_launch_page",
    };
    expect(
      gradeFirstStep(
        artifact,
        step("prepare_sandbox_workspace", {
          files: [
            { artifactId: "art_fake_launch_page", sandboxPath: "/workspace/i" },
          ],
        }),
        artifactAccess,
      ).pass,
    ).toBe(true);
    expect(
      gradeFirstStep(
        artifact,
        step("publish_artifact", {
          republishArtifactId: "art_fake_launch_page",
        }),
        artifactAccess,
      ).pass,
    ).toBe(true);
    const source = byId("preview-en-07");
    const sourceAccess = {
      kind: "source" as const,
      id: "s",
      dirPath: "/kb/attention__src_e9bf929e",
    };
    expect(
      gradeFirstStep(
        source,
        step("read_file", { file_path: "/kb/attention__src_e9bf929e.md" }),
        sourceAccess,
      ).pass,
    ).toBe(true);
    expect(
      gradeFirstStep(source, read({ want: "text", reason: "r" }), sourceAccess)
        .pass,
    ).toBe(false);
  });

  it("classifies replies: invalid tool calls, raw tool-call text and empty replies are not graded", () => {
    expect(classifyReply({ content: "Sure, here it is." }).status).toBe(
      "answered",
    );
    expect(
      classifyReply({
        content: "",
        tool_calls: [{ name: "read_current_page", args: {} }],
      }).status,
    ).toBe("read");
    expect(
      classifyReply({
        content: "",
        tool_calls: [{ name: "read_file", args: {} }],
      }).status,
    ).toBe("tool_call");
    expect(
      classifyReply({ content: "", invalid_tool_calls: [{ name: "x" }] })
        .status,
    ).toBe("invalid");
    expect(
      classifyReply({ content: '<tool_call name="read_current_page">' }).status,
    ).toBe("invalid");
    expect(classifyReply({ content: "  " }).status).toBe("invalid");
  });
});
