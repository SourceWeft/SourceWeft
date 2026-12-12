// @vitest-environment jsdom
import { createElement } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import type { WorkspaceMcpInstall } from "@sourceweft/sdk";
import { mountWithIntl, unmountAll } from "@/test/react";
import { McpTab } from "./tab";

afterEach(unmountAll);

function install(input: Partial<WorkspaceMcpInstall>): WorkspaceMcpInstall {
  return {
    id: "i1",
    teamId: "team_1",
    workspaceId: "workspace_1",
    source: "market",
    marketIdentifier: "search",
    marketVersion: "1.0.0",
    name: "Search",
    summary: "Search MCP",
    transport: "streamable_http",
    endpointUrl: "https://mcp.example.com/mcp",
    status: "active",
    official: false,
    verified: true,
    desktopOnly: false,
    webExecutable: true,
    authType: "none",
    credentialStatus: "not_required",
    enabled: true,
    manifestJson: {},
    signature: null,
    signingKeyId: null,
    lastTestedAt: null,
    lastError: null,
    createdBy: null,
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    tools: [],
    ...input,
  } as WorkspaceMcpInstall;
}

async function statusOf(input: Partial<WorkspaceMcpInstall>) {
  const view = await mountWithIntl(
    createElement(McpTab, {
      installs: [install(input)],
      isLoading: false,
      loadingError: null,
      onSelectionChange: () => undefined,
      searchQuery: "",
      selectedInstallIds: [],
      selectedToolIds: [],
    }),
  );
  const status = view.container.querySelector(
    '[data-testid="hub-mcp-install-status"]',
  );
  assert.ok(status instanceof HTMLElement);
  return status;
}

test("a server the last chat could not reach is marked in the Hub", async () => {
  const status = await statusOf({ lastError: "connection refused" });
  assert.equal(status.dataset.status, "failing");
  assert.match(status.textContent ?? "", /Last use failed/);
  assert.equal(status.title, "connection refused");
  assert.ok(status.querySelector(".bg-amber-500"));
});

test("a healthy server keeps its green dot and tested time", async () => {
  const status = await statusOf({});
  assert.equal(status.dataset.status, "active");
  assert.match(status.textContent ?? "", /Not tested/);
  assert.ok(status.querySelector(".bg-emerald-500"));
});
