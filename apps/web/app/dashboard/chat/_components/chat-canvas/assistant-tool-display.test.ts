import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import type { useTranslations } from "next-intl";
import { getAssistantToolTitle } from "./assistant-tool-display";
import type { ToolCallRecord } from "./types";
import messages from "../../../../../messages/en.json";

const t = createTranslator({
  locale: "en",
  messages,
  namespace: "dashboardChatCanvas",
}) as unknown as ReturnType<typeof useTranslations>;

function skillRead(path: string): ToolCallRecord {
  return {
    id: `call-${path}`,
    tool: "read_file",
    status: "completed",
    input: {
      path,
      filesystemScope: "skills",
      visibility: "internal_instruction",
    },
  } as unknown as ToolCallRecord;
}

describe("getAssistantToolTitle — skill instruction reads", () => {
  it("labels SKILL.md as loading the skill's instructions", () => {
    expect(
      getAssistantToolTitle(skillRead("/skills/internal-comms/SKILL.md"), t),
    ).toBe("Load Internal Comms skill instructions");
  });

  it("names the file for the reference files a skill points at", () => {
    // Progressive disclosure reads several files per turn. Before this, all
    // three rows below read "Load Internal Comms skill instructions", which
    // looked like the agent repeating itself rather than following the skill.
    const titles = [
      "/skills/internal-comms/SKILL.md",
      "/skills/internal-comms/examples/company-newsletter.md",
      "/skills/internal-comms/examples/general-comms.md",
    ].map((path) => getAssistantToolTitle(skillRead(path), t));

    expect(new Set(titles).size).toBe(3);
    expect(titles[1]).toBe(
      "Read examples/company-newsletter.md from Internal Comms",
    );
  });

  it("names the file from the redacted input the server sends", () => {
    // `sanitizeFilesystemToolInputForClient` drops `path`, so a fixture that
    // keeps it proves nothing about what the user sees.
    const redactedRead = (skillPath: string) =>
      ({
        id: skillPath,
        input: {
          filesystemScope: "skills",
          redacted: true,
          skillDisplayName: "Game",
          skillFileName: skillPath.split("/").at(-1),
          skillPath,
          skillSlug: "game",
          visibility: "internal_instruction",
        },
        status: "completed",
        tool: "read_file",
      }) as unknown as ToolCallRecord;

    expect(
      getAssistantToolTitle(redactedRead("/skills/game/SKILL.md"), t),
    ).toBe("Load Game skill instructions");
    expect(
      getAssistantToolTitle(
        redactedRead("/skills/game/references/runtime.md"),
        t,
      ),
    ).toBe("Read references/runtime.md from Game");
  });

  it("falls back to the plain label when the skill cannot be named", () => {
    expect(getAssistantToolTitle(skillRead("/skills"), t)).toBe(
      "Load skill instructions",
    );
  });
});

describe("MCP tool titles", () => {
  it("keeps the full metadata name and excludes execution hashes", () => {
    const toolCall = {
      tool: "mcp__io_github_anycrawl_abc12345__sca_12345678",
      status: "completed",
      input: {},
      mcpDisplay: {
        serverName: "AnyCrawl",
        toolName: "Search full articles failed",
      },
    } as ToolCallRecord;
    expect(getAssistantToolTitle(toolCall, t)).toBe(
      "AnyCrawl · Search full articles failed",
    );
  });
});
