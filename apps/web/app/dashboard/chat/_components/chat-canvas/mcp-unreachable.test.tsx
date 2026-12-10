// @vitest-environment jsdom
import { createElement } from "react";
import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, test, vi } from "vitest";
import {
  MCP_UNAVAILABLE_INSTALL_IDS_KEY,
  MCP_UNAVAILABLE_METADATA_KEY,
  MCP_UNAVAILABLE_STEP_ID,
} from "@sourceweft/contracts";
import { click, mountWithIntl, unmountAll } from "@/test/react";
import { Composer } from "./composer";
import { unreachableMcpServers } from "./mcp-unreachable";
import type { VersionedMessageGroup } from "./types";

afterEach(unmountAll);

function reply(
  groupId: string,
  unavailable?: { names: string[]; ids?: string[] },
): VersionedMessageGroup {
  return {
    groupId,
    role: "assistant",
    latestVersionId: `${groupId}-v`,
    versions: [
      {
        id: `${groupId}-v`,
        content: "answer",
        thinkingSteps: unavailable
          ? [
              {
                id: MCP_UNAVAILABLE_STEP_ID,
                title: "MCP server unavailable",
                status: "completed",
                items: [],
                metadata: {
                  [MCP_UNAVAILABLE_METADATA_KEY]: unavailable.names,
                  ...(unavailable.ids
                    ? { [MCP_UNAVAILABLE_INSTALL_IDS_KEY]: unavailable.ids }
                    : {}),
                },
              },
            ]
          : [],
      },
    ],
  };
}

const user: VersionedMessageGroup = {
  groupId: "u",
  role: "user",
  latestVersionId: "u-v",
  versions: [{ id: "u-v", content: "hi" }],
};

test("the latest reply's unreachable servers are reported while still selected", () => {
  assert.deepEqual(
    unreachableMcpServers({
      messageGroups: [reply("a1", { names: ["Search"], ids: ["i1"] }), user],
      selectedInstallIds: ["i1"],
      selectedToolIds: [],
    }),
    [{ installId: "i1", name: "Search" }],
  );
});

test("a later reply that reached every server clears the report", () => {
  assert.deepEqual(
    unreachableMcpServers({
      messageGroups: [
        reply("a1", { names: ["Search"], ids: ["i1"] }),
        user,
        reply("a2"),
      ],
      selectedInstallIds: ["i1"],
      selectedToolIds: [],
    }),
    [],
  );
});

test("a server that was turned off is no longer reported", () => {
  const messageGroups = [reply("a1", { names: ["Search"], ids: ["i1"] })];
  assert.deepEqual(
    unreachableMcpServers({
      messageGroups,
      selectedInstallIds: ["i2"],
      selectedToolIds: [],
    }),
    [],
  );
  assert.deepEqual(
    unreachableMcpServers({
      messageGroups,
      selectedInstallIds: [],
      selectedToolIds: [],
    }),
    [],
  );
});

test("a reply recorded without ids is reported by name while anything is selected", () => {
  assert.deepEqual(
    unreachableMcpServers({
      messageGroups: [reply("a1", { names: ["Search"] })],
      selectedInstallIds: ["i9"],
      selectedToolIds: [],
    }),
    [{ name: "Search" }],
  );
});

test("the options button is marked and its menu names the server and turns it off", async () => {
  const onMcpSelectionChange = vi.fn();
  const view = await mountWithIntl(
    createElement(Composer, {
      onMcpSelectionChange,
      selectedMcpInstallIds: ["i1", "i2"],
      selectedMcpToolIds: ["t7"],
      unreachableMcpServers: [{ installId: "i1", name: "Search" }],
    }),
  );
  const badge = view.container.querySelector(
    '[data-testid="composer-mcp-unreachable-badge"]',
  );
  assert.ok(badge, "the options button carries the warning mark");

  const trigger = badge.closest("button");
  assert.ok(trigger);
  await act(async () => {
    trigger.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
  });
  const section = document.querySelector(
    '[data-testid="composer-mcp-unreachable"]',
  );
  assert.ok(section, "the menu shows the unreachable servers");
  assert.match(section.textContent ?? "", /Search/);
  assert.match(section.textContent ?? "", /Couldn't connect/);

  const turnOff = [...section.querySelectorAll("button")].find((button) =>
    /Turn off/.test(button.textContent ?? ""),
  );
  assert.ok(turnOff);
  await click(turnOff);
  assert.deepEqual(onMcpSelectionChange.mock.calls, [
    [{ installIds: ["i2"], toolIds: ["t7"] }],
  ]);
});

test("without an unreachable server the options button has no warning mark", async () => {
  const view = await mountWithIntl(
    createElement(Composer, { selectedMcpInstallIds: ["i1"] }),
  );
  assert.equal(
    view.container.querySelector(
      '[data-testid="composer-mcp-unreachable-badge"]',
    ),
    null,
  );
});
