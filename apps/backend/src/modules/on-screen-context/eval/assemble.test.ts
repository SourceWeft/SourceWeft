import { describe, expect, it } from "vitest";
import { ON_SCREEN_EVAL_CASES } from "./cases";
import { assembleFirstRequest, messageText, previewAccess } from "./assemble";

const byId = (id: string) =>
  ON_SCREEN_EVAL_CASES.find((evalCase) => evalCase.id === id)!;

function toolNames(request: Awaited<ReturnType<typeof assembleFirstRequest>>) {
  return request.toolDefinitions.map((definition) => definition.function.name);
}

describe("on-screen evaluation assembly (no model, no database)", () => {
  it("binds read_current_page and states what it reads for a side-panel case", async () => {
    const request = await assembleFirstRequest(byId("read-zh-01"));
    const system = messageText(request.messages[0]!);
    expect(toolNames(request)).toContain("read_current_page");
    expect(system).toContain("<side_panel>");
    expect(system).toContain("This turn it can read: text.");
    expect(messageText(request.messages.at(-1)!)).toBe(
      "右侧今天的 top products",
    );
    expect(request.pageRead).toEqual({ bound: true, wants: ["text"] });
  });

  it("never offers a screenshot in this build", async () => {
    const request = await assembleFirstRequest(byId("read-en-13"));
    expect(request.pageRead.wants).not.toContain("screenshot");
  });

  it("gives an open, unselected source its /kb path and no page tool", async () => {
    const evalCase = byId("preview-zh-07");
    const request = await assembleFirstRequest(evalCase);
    const system = messageText(request.messages[0]!);
    expect(toolNames(request)).not.toContain("read_current_page");
    const access = previewAccess("7cb171e2-contract-2026");
    const dirPath = "dirPath" in access ? access.dirPath : "";
    expect(system).toContain(`Read it at "${dirPath}.md" under /kb`);
    expect(system).toContain("do not include this document");
  });

  it("binds publish_artifact and lists the open artifact by id", async () => {
    const request = await assembleFirstRequest(byId("preview-en-01"));
    const system = messageText(request.messages[0]!);
    expect(toolNames(request)).toContain("publish_artifact");
    expect(system).toContain(
      "Available artifact tools this turn: publish_artifact.",
    );
    expect(system).toContain('id="art_fake_launch_page"');
  });

  it("sends a held-out case's earlier turns before the message", async () => {
    const request = await assembleFirstRequest(byId("held-en-05"));
    const texts = request.messages.slice(1).map(messageText);
    expect(texts.at(-3)).toContain("podcast about home cooking");
    expect(texts.at(-2)).toContain("Pantry Hour");
    expect(texts.at(-1)).toBe("Which of these would be easiest to remember?");
  });

  it("with a preview and the side panel, binds read_current_page and puts the preview first", async () => {
    const request = await assembleFirstRequest(byId("held-en-03"));
    const system = messageText(request.messages[0]!);
    expect(toolNames(request)).toContain("read_current_page");
    expect(system).toContain('id="art_fake_onboarding"');
    expect(system).toContain("a pointing word refers to it first");
  });

  it("puts an attached page in the message the production way", async () => {
    const request = await assembleFirstRequest(byId("noread-en-09"));
    const human = messageText(request.messages.at(-1)!);
    expect(human).toContain('<attached_web_page index="1" kind="page"');
    expect(human).toContain("SSO (SAML)");
  });
});
