import {
  CompositeBackend,
  type AnyBackendProtocol,
  type BackendProtocolV2,
  type DeleteResult,
  type EditResult,
  type FileDownloadResponse,
  type FileInfo,
  type FileUploadResponse,
  type GlobResult,
  type GrepMatch,
  type GrepResult,
  type LsResult,
  type ReadRawResult,
  type ReadResult,
  type WriteResult,
} from "deepagents";
import { fromPermissionPath, isDrivePath } from "./permission-paths";

/**
 * `/`-separated, no duplicate or trailing slash. A Windows drive path keeps
 * its drive (`C:/Users/me`); every other path is rooted at `/`.
 */
function normalizeAbsolute(value: string) {
  const normalized = (value.trim() || "/")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/");
  const absolute =
    isDrivePath(normalized) || normalized.startsWith("/")
      ? normalized
      : `/${normalized}`;
  return absolute.replace(/\/+$/g, "") || "/";
}

function normalizePrefix(prefix: string) {
  return normalizeAbsolute(prefix);
}

/** A path inside the adapter's namespace: always rooted at `/`. */
function normalizePath(path: string | null | undefined) {
  const raw = path?.trim() || "/";
  const normalized = raw.replace(/\\/g, "/").replace(/\/+/g, "/");
  const withLeading = normalized.startsWith("/")
    ? normalized
    : `/${normalized}`;
  return withLeading.replace(/\/+$/g, "") || "/";
}

/**
 * `path` as the inner backend returned it, relative to `prefix`. A drive
 * prefix is matched without regard to case, as NTFS does; a path outside the
 * prefix is returned normalised and otherwise untouched.
 */
function stripPrefix(path: string, prefix: string) {
  const normalized = normalizeAbsolute(path);
  const comparable = isDrivePath(prefix)
    ? normalized.slice(0, prefix.length + 1).toLowerCase()
    : normalized.slice(0, prefix.length + 1);
  const wanted = isDrivePath(prefix) ? prefix.toLowerCase() : prefix;
  if (comparable === wanted) {
    return "/";
  }
  if (comparable === `${wanted}/`) {
    return normalized.slice(prefix.length) || "/";
  }
  return normalized;
}

export class PrefixedBackendAdapter implements BackendProtocolV2 {
  private readonly prefix: string;

  constructor(
    prefix: string,
    private readonly backend: BackendProtocolV2,
  ) {
    this.prefix = normalizePrefix(prefix);
  }

  private toInner(path: string | null | undefined) {
    const normalized = normalizePath(path);
    if (this.prefix === "/") {
      return normalized;
    }
    if (normalized !== "/") {
      return `${this.prefix}${normalized}`;
    }
    // A whole drive is `D:/`, never the drive-relative `D:`.
    return /^[A-Za-z]:$/u.test(this.prefix) ? `${this.prefix}/` : this.prefix;
  }

  private fromInner(path: string) {
    return stripPrefix(path, this.prefix);
  }

  /**
   * Rewrites an inner path back to the outer namespace. The backend protocol
   * leaves `path` optional on success, so an absent path is passed through
   * untouched rather than being coerced.
   */
  private withOuterPath<T extends { path?: string }>(result: T): T {
    return result.path === undefined
      ? result
      : { ...result, path: this.fromInner(result.path) };
  }

  private fileInfo(file: FileInfo): FileInfo {
    const path = this.fromInner(file.path);
    return {
      ...file,
      path:
        file.is_dir && path !== "/" && !path.endsWith("/") ? `${path}/` : path,
    };
  }

  private grepMatch(match: GrepMatch): GrepMatch {
    return {
      ...match,
      path: this.fromInner(match.path),
    };
  }

  async ls(path = "/"): Promise<LsResult> {
    const result = await this.backend.ls(this.toInner(path));
    if (result.error) {
      return result;
    }
    return {
      files: (result.files ?? []).map((file) => this.fileInfo(file)),
    };
  }

  read(
    filePath: string,
    offset?: number,
    limit?: number,
  ): Promise<ReadResult> | ReadResult {
    return this.backend.read(this.toInner(filePath), offset, limit);
  }

  readRaw(filePath: string): Promise<ReadRawResult> | ReadRawResult {
    return this.backend.readRaw(this.toInner(filePath));
  }

  async grep(
    pattern: string,
    path: string | null = "/",
    glob?: string | null,
    maxCount?: number | null,
  ): Promise<GrepResult> {
    const result = await this.backend.grep(
      pattern,
      this.toInner(path),
      glob,
      maxCount,
    );
    if (result.error) {
      return result;
    }
    return {
      matches: (result.matches ?? []).map((match) => this.grepMatch(match)),
      truncated: result.truncated,
    };
  }

  async glob(pattern: string, path = "/"): Promise<GlobResult> {
    const routedPattern = pattern.startsWith("/")
      ? this.toInner(pattern)
      : pattern;
    const result = await this.backend.glob(routedPattern, this.toInner(path));
    if (result.error) {
      return result;
    }
    return {
      files: (result.files ?? []).map((file) => this.fileInfo(file)),
      truncated: result.truncated,
    };
  }

  async write(filePath: string, content: string): Promise<WriteResult> {
    const result = await this.backend.write(this.toInner(filePath), content);
    return result.error ? result : this.withOuterPath(result);
  }

  async edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ): Promise<EditResult> {
    const result = await this.backend.edit(
      this.toInner(filePath),
      oldString,
      newString,
      replaceAll,
    );
    return result.error ? result : this.withOuterPath(result);
  }

  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    if (!this.backend.downloadFiles) {
      throw new Error("Backend does not support downloadFiles");
    }
    const result = await this.backend.downloadFiles(
      paths.map((path) => this.toInner(path)),
    );
    return result.map((item, index) => ({
      ...item,
      path: paths[index] ?? this.fromInner(item.path),
    }));
  }

  async uploadFiles(
    files: Array<[string, Uint8Array]>,
  ): Promise<FileUploadResponse[]> {
    if (!this.backend.uploadFiles) {
      throw new Error("Backend does not support uploadFiles");
    }
    const result = await this.backend.uploadFiles(
      files.map(([path, content]) => [this.toInner(path), content]),
    );
    return result.map((item, index) => ({
      ...item,
      path: files[index]?.[0] ?? this.fromInner(item.path),
    }));
  }
}

/**
 * The agent's backend when the working directory is on a Windows PC.
 *
 * Deep Agents' permission layer hands a backend the path it checked, which for
 * a drive path is the leading-slash form (`/C:/Users/me/...`, see
 * `permission-paths.ts`). Every path argument is turned back into the drive
 * path here, before routing, so the route for the working directory, the PC
 * and the paths returned to the model all stay drive paths. A path that is not
 * in that form passes through unchanged.
 */
export class DrivePathCompositeBackend extends CompositeBackend {
  constructor(
    defaultBackend: AnyBackendProtocol,
    routes: Record<string, AnyBackendProtocol>,
  ) {
    super(defaultBackend, routes);
  }

  override resolveBackendForPath(path: string): [BackendProtocolV2, string] {
    return super.resolveBackendForPath(fromPermissionPath(path));
  }

  override ls(path: string): Promise<LsResult> {
    return super.ls(fromPermissionPath(path));
  }

  override read(
    filePath: string,
    offset?: number,
    limit?: number,
  ): Promise<ReadResult> {
    return super.read(fromPermissionPath(filePath), offset, limit);
  }

  override readRaw(filePath: string): Promise<ReadRawResult> {
    return super.readRaw(fromPermissionPath(filePath));
  }

  override grep(
    pattern: string,
    path?: string | null,
    glob?: string | null,
    maxCount?: number | null,
  ): Promise<GrepResult> {
    return super.grep(
      pattern,
      path == null ? path : fromPermissionPath(path),
      glob,
      maxCount,
    );
  }

  override glob(pattern: string, path?: string): Promise<GlobResult> {
    return super.glob(
      pattern,
      path === undefined ? path : fromPermissionPath(path),
    );
  }

  override write(filePath: string, content: string): Promise<WriteResult> {
    return super.write(fromPermissionPath(filePath), content);
  }

  override edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ): Promise<EditResult> {
    return super.edit(
      fromPermissionPath(filePath),
      oldString,
      newString,
      replaceAll,
    );
  }

  override delete(filePath: string): Promise<DeleteResult> {
    return super.delete(fromPermissionPath(filePath));
  }

  override uploadFiles(
    files: Array<[string, Uint8Array]>,
  ): Promise<FileUploadResponse[]> {
    return super.uploadFiles(
      files.map(([path, content]) => [fromPermissionPath(path), content]),
    );
  }

  override downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    return super.downloadFiles(paths.map((path) => fromPermissionPath(path)));
  }
}
