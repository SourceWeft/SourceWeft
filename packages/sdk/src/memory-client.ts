import type {
  ClearMemoriesResponse,
  CreateMemoryRequest,
  MemoryChangeResponse,
  MemoryListResponse,
  MemorySettingsResponse,
  MemoryWriteResponse,
  UpdateMemoryRequest,
} from "@sourceweft/contracts/memory";
import { HttpClient } from "./http-client";

/** The signed-in person's long-term memories, as seen from one workspace. */
export class MemoryClient {
  constructor(private readonly http: HttpClient) {}

  private base(workspaceId: string) {
    return `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  }

  private item(workspaceId: string, memoryId: string) {
    return `${this.base(workspaceId)}/memories/${encodeURIComponent(memoryId)}`;
  }

  list(workspaceId: string) {
    return this.http.get<MemoryListResponse>(
      `${this.base(workspaceId)}/memories`,
    );
  }

  create(workspaceId: string, input: CreateMemoryRequest) {
    return this.http.post<MemoryWriteResponse>(
      `${this.base(workspaceId)}/memories`,
      input,
    );
  }

  update(workspaceId: string, memoryId: string, input: UpdateMemoryRequest) {
    return this.http.patch<MemoryWriteResponse>(
      this.item(workspaceId, memoryId),
      input,
    );
  }

  /** Soft-delete: `restore` brings it back. */
  remove(workspaceId: string, memoryId: string) {
    return this.http.delete<MemoryChangeResponse>(
      this.item(workspaceId, memoryId),
    );
  }

  restore(workspaceId: string, memoryId: string) {
    return this.http.post<MemoryChangeResponse>(
      `${this.item(workspaceId, memoryId)}/restore`,
    );
  }

  /**
   * Back to the content before the last edit. A `versionId` keys the revert to
   * one exact edit, so a chat-card undo refuses once a later edit has moved the
   * memory on instead of restoring unrelated newer text.
   */
  revert(workspaceId: string, memoryId: string, versionId?: string) {
    return this.http.post<MemoryChangeResponse>(
      `${this.item(workspaceId, memoryId)}/revert`,
      versionId === undefined ? undefined : { versionId },
    );
  }

  /** Permanently removes the personal ones and this workspace's. */
  clear(workspaceId: string) {
    return this.http.delete<ClearMemoriesResponse>(
      `${this.base(workspaceId)}/memories`,
    );
  }

  setWorkspaceEnabled(workspaceId: string, enabled: boolean) {
    return this.http.put<MemorySettingsResponse>(
      `${this.base(workspaceId)}/memory-settings`,
      { enabled },
    );
  }
}
