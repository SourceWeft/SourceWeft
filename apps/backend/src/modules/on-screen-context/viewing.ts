import type { OnScreen } from "@sourceweft/contracts/on-screen";
import type { ViewingContext } from "@sourceweft/on-screen-context";
import { logger } from "../../shared/logger";
import { toObjectRecord } from "../../shared/records";
import { promptTitle } from "../../shared/strings";
import { contentArtifactsService } from "../artifacts";
import { isContentError } from "../content/errors";
import { requireContentSource } from "../sources/guards";
import { findChunkLocation } from "../sources/repository";
import { basename, workingFilesService } from "../working-files";
import { requireContentWorkspace } from "../workspace/guards";

export { onScreenFromMessage } from "./message";

type Viewing = NonNullable<OnScreen["viewing"]>;

export type ResolvedViewing = {
  context: ViewingContext;
  /** The source behind the preview, readable this turn even if not selected. */
  sourceId: string | null;
};

type ViewingScope = { workspaceId: string; userId: string; threadId: string };

async function lookUpViewing(
  scope: ViewingScope,
  viewing: Viewing,
): Promise<ResolvedViewing | null> {
  const { workspaceId, userId, threadId } = scope;
  const { kind, id } = viewing;
  switch (kind) {
    case "artifact": {
      const { artifact } = await contentArtifactsService.getArtifact({
        workspaceId,
        userId,
        artifactId: id,
      });
      return {
        context: {
          kind,
          id,
          title: promptTitle(artifact.title ?? "Untitled"),
          type: artifact.artifactType,
          ...(artifact.status === "ready" ? {} : { status: artifact.status }),
        },
        sourceId: null,
      };
    }
    case "source": {
      const { source } = await requireContentSource({
        workspaceId,
        userId,
        sourceId: id,
      });
      return {
        context: {
          kind,
          id,
          title: promptTitle(source.title),
          type: source.sourceType,
        },
        sourceId: source.id,
      };
    }
    case "workfile": {
      const { file } = await workingFilesService.getWorkingFileById({
        workspaceId,
        userId,
        threadId,
        fileId: id,
      });
      return {
        context: {
          kind,
          id,
          title: promptTitle(basename(file.path)),
          type: file.mimeType,
          path: file.path,
        },
        sourceId: null,
      };
    }
    case "citation": {
      const workspace = await requireContentWorkspace({ workspaceId, userId });
      const chunk = await findChunkLocation({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        chunkId: id,
      });
      if (!chunk) return null;
      const { source } = await requireContentSource({
        workspaceId,
        userId,
        sourceId: chunk.sourceId,
      });
      return {
        context: {
          kind,
          id,
          title: promptTitle(source.title),
          type: source.sourceType,
          location: [
            `chunk ${chunk.chunkNo}`,
            promptTitle(chunk.headingPath ?? ""),
          ]
            .filter(Boolean)
            .join(", "),
        },
        sourceId: source.id,
      };
    }
  }
}

/**
 * What the person has open in preview, read from the database with their own
 * access (Issue #793). Null when nothing is open or it cannot be shown to
 * them: the turn then runs without it. A source's /kb path depends on the
 * whole turn's sources, so the prompt assembly adds it.
 */
export async function resolveViewing(
  input: ViewingScope & { viewing: OnScreen["viewing"] },
): Promise<ResolvedViewing | null> {
  const { viewing } = input;
  if (!viewing) return null;
  try {
    const resolved = await lookUpViewing(input, viewing);
    if (!resolved) {
      logger.info("Open preview not available", { kind: viewing.kind });
    }
    return resolved;
  } catch (error) {
    if (isContentError(error) && error.statusCode < 500) {
      logger.info("Open preview not available", { kind: viewing.kind });
      return null;
    }
    // No error message: a failed query's message carries its parameters.
    const code = toObjectRecord(
      error instanceof Error ? error.cause : null,
    )?.code;
    logger.warn("Failed to look up the open preview", {
      kind: viewing.kind,
      errorName: error instanceof Error ? error.name : typeof error,
      ...(typeof code === "string" ? { errorCode: code } : {}),
    });
    return null;
  }
}
