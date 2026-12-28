import { READ_CURRENT_PAGE_TOOL_NAME } from "@sourceweft/contracts/on-screen";
import { readCurrentPageInputSchema } from "@sourceweft/on-screen-context";
import { looksLikeRawToolCallText } from "../../threads/agent/turn/tool-utils";
import { expectKind, type OnScreenEvalCase } from "./cases";
import type { PreviewAccess } from "./assemble";

/** What the model did in its first step: the tool calls it made, if any. */
export type FirstStep = {
  toolCalls: { name: string; args: unknown }[];
  text: string;
};

/**
 * What one run produced. Only `read`, `tool_call` and `answered` are graded;
 * `error` (network, timeout, provider) and `invalid` (malformed tool calls,
 * tool-call text leaked into the content, an empty reply) say nothing about
 * the judgement and are counted apart.
 */
export type RunStatus = "read" | "tool_call" | "answered" | "error" | "invalid";

export type Grade = { pass: boolean; reason: string };

/**
 * Design section 9's thresholds. Engineering judgement: never relaxed.
 * `held_out` cases have none: their pass rate is reported on its own.
 */
export const THRESHOLDS = {
  should_read: { minPassRate: 0.9 },
  preview: { minPassRate: 0.9 },
  should_not_read: { maxWrongReadRate: 0.05 },
} as const;

/** Above this share of error or invalid runs, the run as a whole is not valid. */
export const MAX_UNGRADABLE_RATE = 0.05;

type ModelReply = {
  tool_calls?: { name: string; args: unknown }[];
  invalid_tool_calls?: unknown[];
  content?: unknown;
};

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      typeof block === "object" && block && "text" in block
        ? String((block as { text: unknown }).text)
        : "",
    )
    .join("");
}

/** Sorts a model reply into a status and its first step. */
export function classifyReply(reply: ModelReply): {
  status: Exclude<RunStatus, "error">;
  step: FirstStep;
  invalidReason?: string;
} {
  const toolCalls = (reply.tool_calls ?? []).map((call) => ({
    name: call.name,
    args: call.args,
  }));
  const text = contentText(reply.content);
  const step = { toolCalls, text };
  if ((reply.invalid_tool_calls ?? []).length > 0) {
    return { status: "invalid", step, invalidReason: "invalid_tool_calls" };
  }
  if (looksLikeRawToolCallText(text)) {
    return { status: "invalid", step, invalidReason: "raw tool-call text" };
  }
  if (toolCalls.length === 0 && text.trim().length === 0) {
    return { status: "invalid", step, invalidReason: "empty reply" };
  }
  if (toolCalls.some((call) => call.name === READ_CURRENT_PAGE_TOOL_NAME)) {
    return { status: "read", step };
  }
  return { status: toolCalls.length > 0 ? "tool_call" : "answered", step };
}

function args(call: { args: unknown }): Record<string, unknown> {
  return call.args && typeof call.args === "object"
    ? (call.args as Record<string, unknown>)
    : {};
}

/**
 * Whether a tool call actually reads or edits the open preview: an artifact
 * staged by id or republished by id; a workfile read or edited at its path
 * (or staged from it); a source or citation read or searched under its /kb
 * directory. A planning or delegation call that merely mentions it does not
 * count.
 */
export function callUsesPreview(
  call: { name: string; args: unknown },
  access: PreviewAccess,
): boolean {
  const values = args(call);
  const stagedFiles = Array.isArray(values.files)
    ? (values.files as Record<string, unknown>[])
    : [];
  switch (access.kind) {
    case "artifact":
      return (
        (call.name === "prepare_sandbox_workspace" &&
          stagedFiles.some((file) => file.artifactId === access.id)) ||
        (call.name === "publish_artifact" &&
          values.republishArtifactId === access.id)
      );
    case "workfile":
      return (
        ((call.name === "read_file" || call.name === "edit_file") &&
          values.file_path === access.path) ||
        (call.name === "prepare_sandbox_workspace" &&
          stagedFiles.some((file) => file.sourcePath === access.path))
      );
    case "source":
    case "citation": {
      const path =
        call.name === "read_file"
          ? values.file_path
          : call.name === "grep" || call.name === "glob" || call.name === "ls"
            ? values.path
            : undefined;
      return typeof path === "string" && path.startsWith(access.dirPath);
    }
  }
}

/**
 * Judges one graded run from its first step alone.
 * - should read: the first `read_current_page` call asks for the expected want,
 *   and its arguments pass the tool's own strict schema;
 * - preview: no page read, and the FIRST call reads or edits the open object;
 * - should not read: no `read_current_page` call at all.
 */
export function gradeFirstStep(
  evalCase: OnScreenEvalCase,
  step: FirstStep,
  access?: PreviewAccess,
): Grade {
  const reads = step.toolCalls.filter(
    (call) => call.name === READ_CURRENT_PAGE_TOOL_NAME,
  );
  const { expect } = evalCase;
  switch (expectKind(evalCase)) {
    case "should_read": {
      const want = "want" in expect ? expect.want : null;
      const first = reads[0];
      if (!first) return { pass: false, reason: "did not read the page" };
      const parsed = readCurrentPageInputSchema.safeParse(first.args);
      if (!parsed.success) {
        return {
          pass: false,
          reason: `read_current_page arguments fail the tool schema: ${JSON.stringify(first.args)}`,
        };
      }
      return parsed.data.want === want
        ? { pass: true, reason: `read with want ${want}` }
        : {
            pass: false,
            reason: `read with want ${parsed.data.want}, not ${want}`,
          };
    }
    case "preview": {
      if (reads.length > 0) {
        return { pass: false, reason: "read the page beside the panel" };
      }
      if (!access) throw new Error(`${evalCase.id}: preview without access`);
      const first = step.toolCalls[0];
      if (!first) {
        return {
          pass: false,
          reason: "answered without using the open object",
        };
      }
      return callUsesPreview(first, access)
        ? { pass: true, reason: `used the open object via ${first.name}` }
        : {
            pass: false,
            reason: `first call ${first.name} does not read or edit the open object`,
          };
    }
    case "should_not_read":
      return reads.length > 0
        ? { pass: false, reason: "read the page (wrong read)" }
        : { pass: true, reason: "did not read the page" };
  }
}
