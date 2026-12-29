/**
 * Paths as Deep Agents' filesystem permissions see them.
 *
 * That layer is POSIX-only: a rule path and every path a file tool is called
 * with must start with `/`, and the closing `/**` deny rules only cover paths
 * of that shape. A Windows PC speaks forward-slash drive paths
 * (`C:/Users/me/...`), so inside the permission layer a drive path is written
 * with a leading slash, `/C:/Users/me/...`. Nothing else uses that form:
 *
 * - rules name it (`permissionRulePaths`);
 * - the patched `validatePath` in `deepagents` turns a drive path a tool was
 *   called with, or a backend returned, into it before matching the rules;
 * - `DrivePathCompositeBackend` turns it back before a backend is asked, so
 *   routes, the PC and everything the model reads keep the drive path.
 */

const DRIVE_PATH = /^[A-Za-z]:\//u;
const PERMISSION_DRIVE_PATH = /^\/[A-Za-z]:(?:\/|$)/u;

/** True for a Windows drive path as a device sends it (`C:/...`). */
export function isDrivePath(path: string): boolean {
  return DRIVE_PATH.test(path);
}

/** A drive path with its drive letter upper-cased; other paths as given. */
export function withUpperCaseDrive(path: string): string {
  return DRIVE_PATH.test(path)
    ? `${path.charAt(0).toUpperCase()}${path.slice(1)}`
    : path;
}

/** `c:/Users/x` → `/C:/Users/x`; any other path is returned as given. */
export function toPermissionPath(path: string): string {
  return DRIVE_PATH.test(path)
    ? `/${path.charAt(0).toUpperCase()}${path.slice(1)}`
    : path;
}

/** `/C:/Users/x` → `C:/Users/x`; any other path is returned as given. */
export function fromPermissionPath(path: string): string {
  if (!PERMISSION_DRIVE_PATH.test(path)) return path;
  const drivePath = `${path.charAt(1).toUpperCase()}${path.slice(2)}`;
  return drivePath.length === 2 ? `${drivePath}/` : drivePath;
}

/**
 * A directory name is not a pattern. Rule paths are matched as globs, so the
 * characters a glob gives meaning to are escaped: `Work (new)` or
 * `files [2026]` in a working directory's path must match only themselves.
 */
function escapeGlob(path: string): string {
  return path.replace(/[\\()[\]{}!*?+@|]/gu, "\\$&");
}

/**
 * The rule paths that cover a directory and everything beneath it, for a
 * mount root or a working directory on a bound PC.
 */
export function permissionRulePaths(root: string): string[] {
  const directory = toPermissionPath(root).replace(/\/+$/gu, "");
  if (directory === "") {
    return ["/**"];
  }
  const literal = escapeGlob(directory);
  return [literal, `${literal}/**`];
}
