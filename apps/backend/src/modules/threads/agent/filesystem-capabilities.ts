import type { FilesystemPermission } from "deepagents";
import {
  SKILLS_MOUNT,
  type AgentFilesystemMountCapability,
} from "@sourceweft/builtin-vfs";
import { permissionRulePaths } from "./permission-paths";

export {
  buildEditFileToolDescription,
  buildFilesystemMountPrompt,
  buildFilesystemToolDescriptions,
  buildGlobToolDescription,
  buildGrepToolDescription,
  buildLsToolDescription,
  buildReadFileToolDescription,
  buildWriteFileToolDescription,
  createDefaultFilesystemMounts,
  createSandboxFilesystemMount,
  KB_READ_FILE_DEFAULT_LINE_LIMIT,
  KB_READ_FILE_MAX_LINE_LIMIT,
  KNOWLEDGE_MOUNT,
  SKILLS_MOUNT,
  WORK_MOUNT,
} from "@sourceweft/builtin-vfs";

const INTERNAL_CONTEXT_PATHS = [
  "/conversation_history",
  "/conversation_history/**",
  "/large_tool_results",
  "/large_tool_results/**",
];

/**
 * Converts SourceWeft's mount capabilities into Deep Agents' native,
 * first-match filesystem permissions. Deep Agents intentionally defaults
 * unmatched paths to allow, so terminal deny rules are always required. An
 * execute-capable SourceWeft CompositeBackend declares its sandbox default as
 * the `/` route, keeping every rule natively scoped; the sandbox provider's
 * path policy remains the authority for shell-visible paths used by `execute`.
 *
 * `/skills` is granted read-only even when the turn advertises no skills mount:
 * `install_skill` can mount one mid-turn, after these rules are fixed.
 *
 * A mount root can be a real directory on a bound PC, so it is written the way
 * the permission layer needs it (`permissionRulePaths`): a Windows drive path
 * in its leading-slash form, and pattern characters in a name escaped.
 */
export function filesystemPermissionsForMounts(
  mounts: AgentFilesystemMountCapability[],
): FilesystemPermission[] {
  const permissions: FilesystemPermission[] = [
    {
      operations: ["read", "write"],
      paths: INTERNAL_CONTEXT_PATHS,
      mode: "deny",
    },
    {
      operations: ["read"],
      paths: ["/"],
      mode: "allow",
    },
  ];

  const permittedMounts = mounts.some(
    (mount) => mount.root === SKILLS_MOUNT.root,
  )
    ? mounts
    : [...mounts, SKILLS_MOUNT];

  for (const mount of permittedMounts) {
    permissions.push({
      operations: ["read"],
      paths: permissionRulePaths(mount.root),
      mode: mount.readable ? "allow" : "deny",
    });
    permissions.push({
      operations: ["write"],
      paths: permissionRulePaths(mount.root),
      mode: mount.writable ? "allow" : "deny",
    });
  }

  permissions.push(
    { operations: ["read"], paths: ["/**"], mode: "deny" },
    { operations: ["write"], paths: ["/**"], mode: "deny" },
  );
  return permissions;
}
export type {
  AgentFilesystemMountCapability,
  AgentFilesystemPromptOptions,
  FilesystemEvidenceRole,
} from "@sourceweft/builtin-vfs";
