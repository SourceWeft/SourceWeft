import assert from "node:assert/strict";
import { createTranslator } from "next-intl";
import type { useTranslations } from "next-intl";
import { test } from "vitest";
import type { AssistantWorkflowBlock } from "./assistant-render-segments";
import type { WorkflowBlockEntry } from "./subagent-grouping";
import {
  getCommandLine,
  getMergedRowTitle,
  getRunningToolLabel,
  mergeToolRows,
  summarizeToolTargets,
} from "./tool-rows";
import type { ToolCallRecord } from "./types";
import messages from "../../../../../messages/en.json";

const t = createTranslator({
  locale: "en",
  messages,
  namespace: "dashboardChatCanvas",
}) as unknown as ReturnType<typeof useTranslations>;

let nextId = 0;

function call(
  tool: string,
  input: Record<string, unknown> = {},
  rest: Partial<ToolCallRecord> = {},
): ToolCallRecord {
  nextId += 1;
  return {
    error: null,
    id: `${tool}-${nextId}`,
    input,
    latencyMs: 1,
    output: null,
    status: "completed",
    tool,
    ...rest,
  };
}

/** A skill read as the server sends it: no `path`, only the redacted fields. */
function skillRead(file: string, slug = "game") {
  return call("read_file", {
    filesystemScope: "skills",
    redacted: true,
    skillDisplayName: slug === "game" ? "Game" : "Report",
    skillFileName: file.split("/").at(-1),
    skillPath: `/skills/${slug}/${file}`,
    skillSlug: slug,
    visibility: "internal_instruction",
  });
}

const THINKING = "thinking";

/** Row sizes in order: 1 for a plain row, n for n blocks sharing a row. */
function rows(...items: (ToolCallRecord | typeof THINKING)[]) {
  const calls = new Map<string, ToolCallRecord>();
  const entries = items.map((item, index): WorkflowBlockEntry => {
    const id = `block-${index}`;
    if (item === THINKING) {
      return {
        block: { id, text: "…", type: "reasoning" } as AssistantWorkflowBlock,
        index,
      };
    }
    calls.set(id, item);
    return {
      block: {
        id,
        toolCallId: item.id,
        type: "tool",
      } as AssistantWorkflowBlock,
      index,
    };
  });
  const result = mergeToolRows(entries, (entry) => calls.get(entry.block.id));
  const order = result.flatMap((row) =>
    row.kind === "merged" ? row.entries : [row.entry],
  );
  // Nothing is dropped or reordered, whatever was merged.
  assert.deepEqual(order, entries);
  return result.map((row) => (row.kind === "merged" ? row.entries.length : 1));
}

test("neighbouring lookups of one kind share a row", () => {
  const ls = () => call("ls", { path: "/workspace" });
  assert.deepEqual(
    rows(
      skillRead("SKILL.md"),
      skillRead("references/runtime.md"),
      skillRead("references/quality.md"),
      ls(),
      skillRead("SKILL.md"),
      skillRead("SKILL.md"),
      call("execute"),
      skillRead("SKILL.md"),
    ),
    [3, 1, 2, 1, 1],
  );
  assert.deepEqual(
    rows(skillRead("SKILL.md"), skillRead("SKILL.md", "report")),
    [1, 1],
  );
  assert.deepEqual(
    rows(skillRead("SKILL.md"), call("read_file", { file_path: "/a.ts" })),
    [1, 1],
  );
});

test("commands and edits keep a row each", () => {
  assert.deepEqual(rows(call("execute"), call("execute")), [1, 1]);
  assert.deepEqual(rows(call("edit_file"), call("edit_file")), [1, 1]);
});

test("a failed or running call keeps its own row and ends the run", () => {
  const read = (rest?: Partial<ToolCallRecord>) =>
    call("read_file", { file_path: "/a.ts" }, rest);
  assert.deepEqual(
    rows(read(), read(), read({ error: "x", status: "error" }), read(), read()),
    [2, 1, 2],
  );
  assert.deepEqual(rows(read(), read(), read({ status: "running" })), [2, 1]);
});

test("reasoning joins a row only between two of its calls", () => {
  const read = () => call("read_file", { file_path: "/a.ts" });
  assert.deepEqual(
    rows(read(), THINKING, read(), THINKING, call("execute")),
    [3, 1, 1],
  );
  assert.deepEqual(rows(read(), THINKING, call("execute")), [1, 1, 1]);
});

test("targets are named once, counted, and told apart by path", () => {
  assert.equal(
    summarizeToolTargets(
      [
        skillRead("SKILL.md"),
        skillRead("examples/racing-3d/main.js"),
        skillRead("examples/racing-3d/main.js"),
        skillRead("examples/shooter-2d/main.js"),
        skillRead("examples/racing-3d/track.js"),
      ],
      ", ",
    ),
    "SKILL.md, racing-3d/main.js ×2, shooter-2d/main.js, track.js",
  );
  assert.equal(
    summarizeToolTargets(
      [call("grep", { pattern: "a/b" }), call("grep", { pattern: "c" })],
      "、",
    ),
    "a/b、c",
  );
  assert.equal(summarizeToolTargets([call("grep"), call("grep")], ", "), "×2");
});

test("titles say what the calls did", () => {
  assert.equal(
    getMergedRowTitle([skillRead("SKILL.md")], t),
    "Read Game skill",
  );
  assert.equal(
    getMergedRowTitle([call("read_file", { path: "/a.ts" })], t),
    "Read files",
  );
  assert.equal(getMergedRowTitle([call("ls")], t), "List files");
  assert.equal(
    getRunningToolLabel(call("execute", { command: "node qa.cjs" }), t),
    "Run command · node qa.cjs",
  );
  assert.equal(
    getRunningToolLabel(
      { ...skillRead("references/runtime.md"), status: "running" },
      t,
    ),
    "Reading references/runtime.md from Game",
  );
});

test("a command is shown by its first line", () => {
  assert.equal(getCommandLine("\n  node a.cjs  \n"), "node a.cjs");
  assert.equal(getCommandLine("cat <<'E' > a\nx\nE"), "cat <<'E' > a …");
  assert.equal(getCommandLine("  "), null);
});
