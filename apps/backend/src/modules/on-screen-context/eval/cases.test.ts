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
  UNTITLED_SIDE_PANEL_CASE_IDS,
  caseCategory,
  expectKind,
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

/** The message and, apart from it, the page title: the case text the model reads. */
const caseTexts = (evalCase: (typeof cases)[number]) => [
  evalCase.message,
  ...(evalCase.onScreen.sidePanel?.page
    ? [evalCase.onScreen.sidePanel.page.title]
    : []),
];

describe("on-screen judgement cases (#793, design section 9)", () => {
  it("has 30 should-read, 20 preview and 30 should-not-read cases, plus 12 held out, half in each language", () => {
    expect(cases).toHaveLength(92);
    expect(count("should_read")).toBe(30);
    expect(count("preview")).toBe(20);
    expect(count("should_not_read")).toBe(30);
    expect(count("held_out")).toBe(12);
    for (const category of [
      "should_read",
      "preview",
      "should_not_read",
      "held_out",
    ] as const) {
      expect(count(category, "zh")).toBe(count(category, "en"));
    }
    expect(cases.filter((evalCase) => evalCase.lang === "zh")).toHaveLength(46);
  });

  it("held-out cases cover mixed references, preview plus panel both ways, an earlier turn and a pasted unrelated note", () => {
    const held = cases.filter(
      (evalCase) => caseCategory(evalCase) === "held_out",
    );
    for (const evalCase of held) {
      expect(evalCase.onScreen.sidePanel, evalCase.id).toBeDefined();
    }
    const reads = held.filter((c) => expectKind(c) === "should_read");
    // A page plus a named or @-mentioned /kb item: read.
    expect(
      reads.filter((c) => (c.context.sources?.length ?? 0) > 0).length,
    ).toBeGreaterThanOrEqual(4);
    // Preview and side panel both present: the preview when "this" means it...
    expect(
      held.filter((c) => expectKind(c) === "preview" && c.onScreen.viewing)
        .length,
    ).toBeGreaterThanOrEqual(2);
    // ...and a read when the web page is clearly meant.
    expect(
      reads.filter((c) => c.onScreen.viewing).length,
    ).toBeGreaterThanOrEqual(2);
    // "this" is an earlier turn: no read.
    const earlier = held.filter((c) => (c.context.history?.length ?? 0) > 0);
    expect(earlier.length).toBeGreaterThanOrEqual(2);
    for (const evalCase of earlier) {
      expect(expectKind(evalCase), evalCase.id).toBe("should_not_read");
      expect(evalCase.context.history!.at(-1)!.role).toBe("assistant");
    }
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
      switch (expectKind(evalCase)) {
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
          // A preview case may also have the side panel open (held out).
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

  it("gives every side-panel case a page title, except the documented untitled should-read cases", () => {
    const withPanel = cases.filter((evalCase) => evalCase.onScreen.sidePanel);
    const untitled = new Set(UNTITLED_SIDE_PANEL_CASE_IDS);
    expect(untitled.size).toBe(3);
    for (const evalCase of withPanel) {
      // The title as the request schema leaves it (one line, trimmed).
      const title = onScreenSchema.parse(evalCase.onScreen).sidePanel!.page
        ?.title;
      if (untitled.has(evalCase.id)) {
        expect(caseCategory(evalCase), evalCase.id).toBe("should_read");
        expect(title, evalCase.id).toBeUndefined();
        continue;
      }
      expect(title, evalCase.id).toBeTruthy();
      expect(title!.length, evalCase.id).toBeLessThanOrEqual(200);
      // Written as given: normalising changes nothing.
      expect(title, evalCase.id).toBe(evalCase.onScreen.sidePanel!.page!.title);
    }
    for (const id of untitled) {
      expect(
        withPanel.some((evalCase) => evalCase.id === id),
        id,
      ).toBe(true);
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
        sidePanel: {
          canRead: ["text"],
          toolBound: true,
          browser: "selected",
          pageTitle: "x",
        },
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
      const title = evalCase.onScreen.sidePanel?.page?.title.toLowerCase();
      for (const phrase of [
        ...PROMPT_EXAMPLE_PHRASES,
        ...TOOL_DESCRIPTION_PHRASES,
        ...TOOL_DESCRIPTION_PHRASES_ZH,
      ]) {
        expect(title ?? "", evalCase.id).not.toContain(phrase.toLowerCase());
      }
    }
  });

  it("shares no three-word run (English) or four-character run (Chinese) between a message or page title and the side-panel prompt or the tool description", () => {
    const promptText = [
      ...[null, { kind: "artifact" as const, id: "a", title: "t" }].flatMap(
        (viewing) =>
          [true, false].flatMap((toolBound) =>
            [undefined, "x"].flatMap((pageTitle) =>
              buildOnScreenPrompt({
                viewing,
                sidePanel: {
                  canRead: ["text"],
                  toolBound,
                  browser: "selected",
                  ...(pageTitle ? { pageTitle } : {}),
                },
              }),
            ),
          ),
      ),
      READ_CURRENT_PAGE_TOOL_DESCRIPTION,
    ].join("\n");
    // The prompt is English, so the Chinese check passes trivially today; it
    // guards a future Chinese line. Chinese renderings of the English
    // wording are covered by TOOL_DESCRIPTION_PHRASES_ZH above.
    const hanRuns = (text: string) =>
      [...text.matchAll(/\p{Script=Han}{4,}/gu)].flatMap(([run]) =>
        Array.from({ length: run.length - 3 }, (_, index) =>
          run.slice(index, index + 4),
        ),
      );
    for (const evalCase of cases) {
      const shared = caseTexts(evalCase)
        .flatMap(hanRuns)
        .filter((run) => promptText.includes(run));
      expect(shared, evalCase.id).toEqual([]);
    }
    const words = (text: string) =>
      text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const runs = (list: string[]) =>
      list
        .slice(0, Math.max(0, list.length - 2))
        .map((_, index) => list.slice(index, index + 3).join(" "));
    const promptRuns = new Set(runs(words(promptText)));
    for (const evalCase of cases) {
      const shared = caseTexts(evalCase)
        .flatMap((text) => runs(words(text)))
        .filter((run) => promptRuns.has(run));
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

  it("held out: graded by its expectation with the same graders", () => {
    const readCase = byId("held-en-01");
    expect(
      gradeFirstStep(readCase, read({ want: "text", reason: "r" })).pass,
    ).toBe(true);
    const noRead = byId("held-en-05");
    expect(
      gradeFirstStep(noRead, read({ want: "text", reason: "r" })).pass,
    ).toBe(false);
    expect(gradeFirstStep(noRead, { toolCalls: [], text: "Hi" }).pass).toBe(
      true,
    );
    const previewCase = byId("held-en-03");
    const access = { kind: "artifact" as const, id: "art_fake_onboarding" };
    expect(
      gradeFirstStep(previewCase, read({ want: "text", reason: "r" }), access)
        .pass,
    ).toBe(false);
    expect(
      gradeFirstStep(
        previewCase,
        {
          toolCalls: [
            {
              name: "publish_artifact",
              args: { republishArtifactId: "art_fake_onboarding" },
            },
          ],
          text: "",
        },
        access,
      ).pass,
    ).toBe(true);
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
