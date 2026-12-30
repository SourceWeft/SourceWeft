import assert from "node:assert/strict";
import {
  AIMessage,
  type BaseMessage,
  type ToolMessage,
} from "@langchain/core/messages";
import type { StructuredToolInterface } from "@langchain/core/tools";
import {
  StateBackend,
  createDeepAgent,
  createFilesystemMiddleware,
  type SandboxBackendProtocolV2,
} from "deepagents";
import { test } from "vitest";
import { ScriptedChatModel } from "../../../test/chat-model";
import { SelectedSkillsBackend } from "../../skills/backend";
import {
  createDefaultFilesystemMounts,
  filesystemPermissionsForMounts,
} from "./filesystem-capabilities";
import { readOnlyChildMiddleware } from "./subagents/read-only";
import {
  buildAgentBackend,
  filesystemMountsForPrompt,
} from "./turn/turn-assembly";

// A conversation bound to a PC works in a real directory of that PC, and the
// agent's file tools, its permission rules and its commands all name files by
// their real path. These tests run the installed deepagents with a scripted
// model against a recording stand-in for the PC: what matters is which paths
// the PC is asked for, which calls never reach it, and which path form the
// model reads back.

const WINDOWS_ROOT =
  "C:/Users/Test/AppData/Roaming/app/task-workspaces/id/files";

type ToolCall = { id: string; name: string; args: Record<string, unknown> };

/** A bound PC that records every path it is asked for. */
function recordingDevice(root: string, extraListing: string[] = []) {
  const seen: string[] = [];
  const record = (operation: string, path: unknown) => {
    seen.push(`${operation} ${String(path)}`);
  };
  const backend = {
    id: "recording-device",
    async execute() {
      return { output: "", exitCode: 0, truncated: false };
    },
    async ls(path: string) {
      record("ls", path);
      return {
        files: [
          { path: `${root}/a.txt`, is_dir: false },
          ...extraListing.map((entry) => ({ path: entry, is_dir: false })),
        ],
      };
    },
    async read(path: string) {
      record("read", path);
      return { content: "CONTENT-OF-A" };
    },
    async readRaw(path: string) {
      record("readRaw", path);
      return { error: "not used" };
    },
    async grep(_pattern: string, path: string) {
      record("grep", path);
      return {
        matches: [{ path: `${root}/a.txt`, line: 1, text: "CONTENT-OF-A" }],
      };
    },
    async glob(_pattern: string, path: string) {
      record("glob", path);
      return { files: [{ path: `${root}/a.txt`, is_dir: false }] };
    },
    async write(path: string) {
      record("write", path);
      return { path };
    },
    async edit(path: string) {
      record("edit", path);
      return { path, occurrences: 1 };
    },
  };
  return { seen, backend: backend as unknown as SandboxBackendProtocolV2 };
}

function localTurn(root: string, device: SandboxBackendProtocolV2) {
  const filesystemBackend = {
    backend: new StateBackend(),
    knowledgeBackend: new StateBackend(),
    workingFilesBackend: new StateBackend(),
    skillsBackend: new SelectedSkillsBackend([]),
    localFiles: true,
    filesystemMounts: createDefaultFilesystemMounts({
      skillsEnabled: false,
    }).filter((mount) => mount.backendKind !== "workfiles"),
  } as unknown as Parameters<typeof buildAgentBackend>[0]["filesystemBackend"];
  const sandboxRuntime = {
    backend: device,
    pathPolicy: { workspaceRoot: root },
  } as unknown as Parameters<typeof buildAgentBackend>[0]["sandboxRuntime"];
  return {
    backend: buildAgentBackend({ filesystemBackend, sandboxRuntime }),
    permissions: filesystemPermissionsForMounts(
      filesystemMountsForPrompt({ filesystemBackend, sandboxRuntime }),
    ),
  };
}

/** Run the scripted tool calls through a real agent; returns each call's output. */
async function runCalls(turn: ReturnType<typeof localTurn>, calls: ToolCall[]) {
  let step = 0;
  const model = new ScriptedChatModel(() => {
    const call = calls[step++];
    return call
      ? new AIMessage({ content: "", tool_calls: [call] })
      : new AIMessage("done");
  });
  const agent = createDeepAgent({
    model: model as never,
    backend: turn.backend,
    permissions: turn.permissions,
  });
  const result = await agent.invoke({
    messages: [{ role: "user", content: "work in the folder" }],
  });
  return (id: string) =>
    JSON.stringify(
      (result.messages as BaseMessage[]).find(
        (message) =>
          message.getType() === "tool" &&
          (message as ToolMessage).tool_call_id === id,
      )?.content ?? null,
    );
}

test("a Windows PC's working directory is usable by every file tool", async () => {
  const device = recordingDevice(WINDOWS_ROOT);
  const output = await runCalls(localTurn(WINDOWS_ROOT, device.backend), [
    {
      id: "read",
      name: "read_file",
      args: { file_path: `${WINDOWS_ROOT}/a.txt` },
    },
    {
      id: "write",
      name: "write_file",
      args: { file_path: `${WINDOWS_ROOT}/new.txt`, content: "x" },
    },
    {
      id: "edit",
      name: "edit_file",
      args: {
        file_path: `${WINDOWS_ROOT}/a.txt`,
        old_string: "A",
        new_string: "B",
      },
    },
    { id: "ls", name: "ls", args: { path: WINDOWS_ROOT } },
    {
      id: "glob",
      name: "glob",
      args: { pattern: "*.txt", path: WINDOWS_ROOT },
    },
    {
      id: "grep",
      name: "grep",
      args: { pattern: "CONTENT", path: WINDOWS_ROOT },
    },
    {
      // NTFS does not tell drive letters apart by case; neither may the rules.
      id: "lower",
      name: "read_file",
      args: {
        file_path: `c${WINDOWS_ROOT.slice(1)}/a.txt`,
      },
    },
  ]);

  assert.ok(output("read").includes("CONTENT-OF-A"), output("read"));
  assert.ok(output("write").includes("new.txt"), output("write"));
  assert.ok(!output("write").includes("Error"), output("write"));
  assert.ok(!output("edit").includes("Error"), output("edit"));
  assert.ok(output("lower").includes("CONTENT-OF-A"), output("lower"));
  for (const id of ["ls", "glob", "grep"]) {
    assert.ok(output(id).includes(`${WINDOWS_ROOT}/a.txt`), output(id));
  }
  // The model reads back the same drive path it uses in commands.
  for (const id of ["read", "write", "edit", "ls", "glob", "grep", "lower"]) {
    assert.ok(!output(id).includes("/C:/"), `${id}: ${output(id)}`);
  }
  // The PC is addressed by drive paths only.
  assert.deepEqual(device.seen, [
    `read ${WINDOWS_ROOT}/a.txt`,
    `write ${WINDOWS_ROOT}/new.txt`,
    `edit ${WINDOWS_ROOT}/a.txt`,
    `ls ${WINDOWS_ROOT}`,
    `glob ${WINDOWS_ROOT}`,
    `grep ${WINDOWS_ROOT}`,
    `read ${WINDOWS_ROOT}/a.txt`,
  ]);
});

test("paths outside a Windows working directory never reach the PC", async () => {
  const outside = "C:/Users/Test/.ssh/id_rsa";
  const device = recordingDevice(WINDOWS_ROOT, [outside]);
  const output = await runCalls(localTurn(WINDOWS_ROOT, device.backend), [
    { id: "same-drive", name: "read_file", args: { file_path: outside } },
    {
      id: "other-drive",
      name: "write_file",
      args: { file_path: "D:/other/x.txt", content: "x" },
    },
    {
      id: "sibling",
      name: "read_file",
      args: { file_path: `${WINDOWS_ROOT}-other/a.txt` },
    },
    {
      id: "traversal",
      name: "read_file",
      args: { file_path: `${WINDOWS_ROOT}/../../secret.txt` },
    },
    { id: "ls", name: "ls", args: { path: WINDOWS_ROOT } },
  ]);

  assert.ok(
    output("same-drive").includes("permission denied for read"),
    output("same-drive"),
  );
  assert.ok(
    output("other-drive").includes("permission denied for write"),
    output("other-drive"),
  );
  assert.ok(
    output("sibling").includes("permission denied for read"),
    output("sibling"),
  );
  assert.ok(output("traversal").includes("Error"), output("traversal"));
  // An entry the PC lists from outside the directory is not shown.
  assert.ok(output("ls").includes(`${WINDOWS_ROOT}/a.txt`), output("ls"));
  assert.ok(!output("ls").includes(".ssh"), output("ls"));
  assert.deepEqual(device.seen, [`ls ${WINDOWS_ROOT}`]);
});

// A folder name is not a pattern: brackets, braces and the like in a working
// directory's path must match themselves in the permission rules.
for (const root of [
  "/Users/me/Work (new)/files [2026]",
  "/Users/me/a{b,c}/d!e+f@g",
  "C:/Users/John (Work)/files [2026]",
]) {
  test(`a working directory with pattern characters is usable — ${root}`, async () => {
    const device = recordingDevice(root);
    const output = await runCalls(localTurn(root, device.backend), [
      { id: "read", name: "read_file", args: { file_path: `${root}/a.txt` } },
      {
        id: "write",
        name: "write_file",
        args: { file_path: `${root}/new.txt`, content: "x" },
      },
      {
        id: "outside",
        name: "read_file",
        args: { file_path: `${root.replace(/\/[^/]+$/, "")}/other/a.txt` },
      },
    ]);

    assert.ok(output("read").includes("CONTENT-OF-A"), output("read"));
    assert.ok(!output("write").includes("Error"), output("write"));
    assert.ok(
      output("outside").includes("permission denied for read"),
      output("outside"),
    );
    assert.deepEqual(device.seen, [
      `read ${root}/a.txt`,
      `write ${root}/new.txt`,
    ]);
  });
}

test("a read-only sub-agent is scoped to a Windows working directory", async () => {
  const device = recordingDevice(WINDOWS_ROOT);
  const { backend } = localTurn(WINDOWS_ROOT, device.backend);
  const [filesystem] = readOnlyChildMiddleware({
    backend,
    workingDirectory: WINDOWS_ROOT,
    middleware: [],
  });
  const readFile = (
    (filesystem?.tools ?? []) as StructuredToolInterface[]
  ).find((entry) => entry.name === "read_file");
  assert.ok(readFile, "the read-only sub-agent has read_file");
  const read = async (path: string, id: string) => {
    const message = (await readFile.invoke(
      { type: "tool_call", name: "read_file", args: { file_path: path }, id },
      { configurable: { thread_id: "read-only-child" } },
    )) as ToolMessage;
    return JSON.stringify(message.content);
  };

  const inside = await read(`${WINDOWS_ROOT}/a.txt`, "inside");
  const outside = await read("C:/Users/Test/.ssh/id_rsa", "outside");

  assert.ok(inside.includes("CONTENT-OF-A"), inside);
  assert.ok(outside.includes("permission denied for read"), outside);
  assert.deepEqual(device.seen, [`read ${WINDOWS_ROOT}/a.txt`]);
});

test("the installed deepagents accepts a drive path where it checks a rule", () => {
  // The dependency patch this relies on: without it a rule path that names a
  // Windows directory fails agent construction ("path must be absolute").
  assert.doesNotThrow(() =>
    createFilesystemMiddleware({
      permissions: [
        {
          operations: ["read"],
          paths: ["C:/Users/Test/files", "C:/Users/Test/files/**"],
          mode: "allow",
        },
      ],
    }),
  );
});
