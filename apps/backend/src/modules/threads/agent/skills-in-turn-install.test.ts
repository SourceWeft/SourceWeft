import assert from "node:assert/strict";
import {
  AIMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { Command, MemorySaver } from "@langchain/langgraph";
import {
  CompositeBackend,
  StateBackend,
  createDeepAgent,
  type SandboxBackendProtocolV2,
} from "deepagents";
import { tool } from "langchain";
import { test } from "vitest";
import { z } from "zod";
import { ScriptedChatModel } from "../../../test/chat-model";
import { SelectedSkillsBackend } from "../../skills/backend";
import { inlineSkillContent } from "../../skills/file-content";
import type { EnabledSkillDescriptor } from "../../skills/types";
import {
  createDefaultFilesystemMounts,
  filesystemPermissionsForMounts,
} from "./filesystem-capabilities";
import {
  buildAgentBackend,
  filesystemMountsForPrompt,
  skillMetadataForTurn,
} from "./turn/turn-assembly";

// A skill mounted by a tool call must be readable by the NEXT tool call of the
// same agent run — that is what lets `install_skill` be followed by use within
// one turn. Runs the installed deepagents with a scripted model; no network.
//
// It also pins a deepagents behaviour we rely on knowing: since 1.14 the
// skills list is a last-value channel read before every model call, so a tool
// that writes `skillsMetadata` replaces the list and the next model call's
// prompt shows exactly what was written. A tool that installs a skill must
// therefore write the whole list, not only the new entry.

function skill(name: string): EnabledSkillDescriptor {
  const description = `${name} unique instructions`;
  const markdown = `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\nBODY-OF-${name}`;
  return {
    workspaceSkillId: `workspace-${name}`,
    sourceType: "workspace_custom",
    name,
    version: "1.0.0",
    description,
    ...inlineSkillContent([
      {
        path: "SKILL.md",
        contentText: markdown,
        mimeType: "text/markdown",
        sizeBytes: Buffer.byteLength(markdown),
        contentHash: `hash-${name}`,
      },
    ]),
  };
}

async function run(initial: EnabledSkillDescriptor[]) {
  // Captures the system prompt of every call: install, then read, then done.
  const prompts: string[] = [];
  let step = 0;
  const model = new ScriptedChatModel((messages) => {
    prompts.push(
      messages
        .filter((message) => message.getType() === "system")
        .map((message) => String(message.content))
        .join("\n"),
    );
    step += 1;
    return step === 1
      ? new AIMessage({
          content: "",
          tool_calls: [{ id: "call-install", name: "install_skill", args: {} }],
        })
      : step === 2
        ? new AIMessage({
            content: "",
            tool_calls: [
              {
                id: "call-read",
                name: "read_file",
                args: { file_path: "/skills/new-skill/SKILL.md" },
              },
            ],
          })
        : new AIMessage("done");
  });
  const skillsBackend = new SelectedSkillsBackend([...initial]);
  const installed = skill("new-skill");
  const installSkill = tool(
    async (_input, runtime) => {
      skillsBackend.addSkill(installed);
      return new Command({
        update: {
          skillsMetadata: skillMetadataForTurn([...initial, installed]),
          messages: [
            new ToolMessage({
              content: "Installed new-skill. Read /skills/new-skill/SKILL.md.",
              tool_call_id: runtime.toolCall?.id ?? "call-install",
            }),
          ],
        },
      });
    },
    { name: "install_skill", description: "install", schema: z.object({}) },
  );
  const agent = createDeepAgent({
    model: model as never,
    tools: [installSkill],
    backend: new CompositeBackend(new StateBackend(), {
      "/skills/": skillsBackend,
    }),
    checkpointer: new MemorySaver(),
    skills: ["/skills/"],
  });
  const config = { configurable: { thread_id: `spike-${initial.length}` } };
  const effective = await agent.updateState(config, {
    skillsMetadata: skillMetadataForTurn(initial),
  });
  const result = await agent.invoke(
    { messages: [{ role: "user", content: "install and use new-skill" }] },
    effective,
  );
  const readResult = (result.messages as BaseMessage[]).find(
    (message) =>
      message.getType() === "tool" &&
      (message as ToolMessage).tool_call_id === "call-read",
  );
  return {
    prompts,
    readResult: JSON.stringify(readResult?.content ?? null),
  };
}

for (const [label, initial] of [
  ["workspace had no skills at turn start", []],
  ["workspace already had a skill at turn start", [skill("old-skill")]],
] as const) {
  test(`in-turn install — ${label}`, async () => {
    const { prompts, readResult } = await run([...initial]);
    assert.ok(
      readResult.includes("BODY-OF-new-skill"),
      readResult.slice(0, 300),
    );
    assert.equal(prompts[0]?.includes("new-skill unique instructions"), false);
    assert.equal(prompts[1]?.includes("new-skill unique instructions"), true);
    for (const existing of initial) {
      assert.equal(prompts[1]?.includes(existing.description), true);
    }
  });
}

// The tests above grant no permissions, so they cannot see a denial. A turn
// builds its permissions from the mounts it advertises, and a turn that starts
// with no skills advertises no /skills mount (and passes Deep Agents no skills
// list). What it installs must still be readable, and still not writable.
for (const executeCapable of [false, true]) {
  test(`in-turn install under turn permissions — ${executeCapable ? "with" : "without"} a sandbox`, async () => {
    const skillsBackend = new SelectedSkillsBackend([]);
    const filesystemBackend = {
      backend: new StateBackend(),
      knowledgeBackend: new StateBackend(),
      workingFilesBackend: new StateBackend(),
      skillsBackend,
      localFiles: false,
      filesystemMounts: createDefaultFilesystemMounts({
        skillsEnabled: false,
      }),
    } as unknown as Parameters<
      typeof buildAgentBackend
    >[0]["filesystemBackend"];
    const sandboxRuntime = executeCapable
      ? ({
          backend: Object.assign(new StateBackend(), {
            id: "in-turn-install-sandbox",
            async execute() {
              return { output: "", exitCode: 0, truncated: false };
            },
          }) as unknown as SandboxBackendProtocolV2,
          pathPolicy: { workspaceRoot: "/workspace" },
        } as unknown as Parameters<
          typeof buildAgentBackend
        >[0]["sandboxRuntime"])
      : null;
    const installed = skill("new-skill");
    const installSkill = tool(
      async () => {
        skillsBackend.addSkill(installed);
        return "Installed new-skill.";
      },
      { name: "install_skill", description: "install", schema: z.object({}) },
    );
    const calls = [
      { id: "call-install", name: "install_skill", args: {} },
      { id: "call-ls", name: "ls", args: { path: "/skills" } },
      {
        id: "call-read",
        name: "read_file",
        args: { file_path: "/skills/new-skill/SKILL.md" },
      },
      {
        id: "call-write",
        name: "write_file",
        args: { file_path: "/skills/new-skill/notes.md", content: "x" },
      },
    ];
    let step = 0;
    const model = new ScriptedChatModel(() => {
      const call = calls[step++];
      return call
        ? new AIMessage({ content: "", tool_calls: [call] })
        : new AIMessage("done");
    });
    const agent = createDeepAgent({
      model: model as never,
      tools: [installSkill],
      backend: buildAgentBackend({ filesystemBackend, sandboxRuntime }),
      permissions: filesystemPermissionsForMounts(
        filesystemMountsForPrompt({ filesystemBackend, sandboxRuntime }),
      ),
    });
    const result = await agent.invoke({
      messages: [{ role: "user", content: "install and use new-skill" }],
    });
    const output = (id: string) =>
      JSON.stringify(
        (result.messages as BaseMessage[]).find(
          (message) =>
            message.getType() === "tool" &&
            (message as ToolMessage).tool_call_id === id,
        )?.content ?? null,
      );

    assert.ok(output("call-ls").includes("new-skill"), output("call-ls"));
    assert.ok(
      output("call-read").includes("BODY-OF-new-skill"),
      output("call-read"),
    );
    assert.ok(
      output("call-write").includes("permission denied for write"),
      output("call-write"),
    );
  });
}
