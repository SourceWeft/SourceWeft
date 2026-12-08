import {
  artifactExecutionCsp,
  inertArtifactCsp,
  serializeRuntimeGrant,
  ARTIFACT_EXECUTION_POLICY_HEADER,
  ARTIFACT_RUNTIME_HEADER,
  NO_RUNTIME_GRANT,
  type ArtifactExecutionPolicy,
  type ArtifactRuntimeGrant,
} from "@sourceweft/contracts/artifact-execution";
import type { Context } from "hono";
import { config } from "../../../shared/config";
import type { Hono } from "hono";
import {
  createArtifactShareRequestSchema,
  updateArtifactShareRequestSchema,
} from "@sourceweft/contracts";
import { contentArtifactsService } from "../../../modules/artifacts";
import { renderableArtifactBody } from "../../../modules/artifact-records/runtime";
import { sharingService } from "../../../modules/sharing";
import type { ShareMutationResult } from "../../../modules/sharing";
import {
  getSessionUserId,
  requireSession,
} from "../../middleware/auth-session";
import { ApiError, ApiResponse } from "../../response/api-response";
import { ensureObjectBody, requireRouteParam } from "./helpers";

/** `not_found` hides existence from callers who lack access to the artifact. */
function unwrapShareResult<T>(result: ShareMutationResult<T>): T {
  if (result.ok) {
    return result.value;
  }
  if (result.reason === "forbidden") {
    throw ApiError.forbidden(
      "Only the artifact's creator or a workspace admin can share it.",
    );
  }
  if (result.reason === "creator_suspended") {
    throw new ApiError(
      409,
      "SHARE_CREATOR_SUSPENDED",
      "This link was created by a suspended account. Remove it and share again.",
    );
  }
  throw new ApiError(404, "ARTIFACT_NOT_FOUND", "Artifact not found");
}

function requestedVersion(c: Context) {
  const values = c.req.queries("artifactVersionId");
  if (!values) return undefined;
  if (
    values.length !== 1 ||
    !values[0]?.trim() ||
    values[0] !== values[0].trim()
  )
    throw ApiError.validation({
      artifactVersionId: ["Expected one non-empty version identifier"],
    });
  return values[0];
}

function applyFilePolicy(
  c: Context,
  file: {
    contentType: string;
    executionPolicy?: ArtifactExecutionPolicy;
    runtimeGrant?: ArtifactRuntimeGrant;
  },
) {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  if (file.executionPolicy) {
    c.header(ARTIFACT_EXECUTION_POLICY_HEADER, file.executionPolicy);
    const runtime = serializeRuntimeGrant(
      file.runtimeGrant ?? NO_RUNTIME_GRANT,
    );
    if (runtime) c.header(ARTIFACT_RUNTIME_HEADER, runtime);
    c.header(
      "Content-Security-Policy",
      artifactExecutionCsp(
        file.executionPolicy,
        config.auth.artifactFrameOrigins,
        file.runtimeGrant,
      ),
    );
    c.header("Cache-Control", "private, no-store");
  } else {
    c.header(
      "Content-Security-Policy",
      inertArtifactCsp(config.auth.artifactFrameOrigins),
    );
    if (c.req.query("artifactVersionId"))
      c.header("Cache-Control", "private, no-store");
  }
}

export function registerArtifactRoutes(app: Hono) {
  app.get("/artifacts", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const limitParam = c.req.query("limit");
    const limit = limitParam
      ? Math.min(Math.max(Number.parseInt(limitParam, 10) || 100, 1), 200)
      : undefined;

    const view = c.req.query("view");
    if (view !== undefined && view !== "summary") {
      throw ApiError.validation({
        view: ["Expected 'summary' when the view parameter is provided."],
      });
    }

    const input = {
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      limit,
      cursor: c.req.query("cursor"),
    };
    const result =
      view === "summary"
        ? await contentArtifactsService.listArtifactSummaries(input)
        : await contentArtifactsService.listArtifacts(input);

    return ApiResponse.success(c, result);
  });

  app.get("/artifacts/:id/file", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.getArtifactFile({
      artifactVersionId: requestedVersion(c),
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header(
      "Cache-Control",
      c.req.query("artifactVersionId")
        ? "private, no-store"
        : "private, max-age=60",
    );
    applyFilePolicy(c, result);
    if (result.renderer) {
      c.header("X-SourceWeft-Artifact-Renderer", result.renderer);
    }
    return c.body(
      renderableArtifactBody(result, c.req.query("runtime") === "1"),
    );
  });

  app.get("/artifacts/:id/versions/:versionId/media", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }
    const result = await contentArtifactsService.getArtifactVersionMedia({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      artifactVersionId: requireRouteParam(c, "versionId"),
      userId: getSessionUserId(session),
    });
    return ApiResponse.success(c, result);
  });

  app.get("/artifacts/:id/versions/:versionId/media/:resource", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }
    const resource = requireRouteParam(c, "resource");
    if (resource !== "video" && resource !== "cover") {
      throw new ApiError(
        404,
        "ARTIFACT_VERSION_MEDIA_NOT_FOUND",
        "Artifact version media not found",
      );
    }
    const result = await contentArtifactsService.getArtifactVersionMediaBytes({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      artifactVersionId: requireRouteParam(c, "versionId"),
      userId: getSessionUserId(session),
      resource,
      range: c.req.header("range"),
      ifNoneMatch: c.req.header("if-none-match"),
      download: c.req.query("download") === "1",
    });
    c.header("ETag", result.etag);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "private, no-cache, max-age=0, must-revalidate");
    if (result.kind === "not_modified") {
      return c.body(null, 304);
    }
    c.header("Accept-Ranges", "bytes");
    if (result.kind === "range_not_satisfiable") {
      c.header("Content-Range", `bytes */${result.totalLength}`);
      return c.body(null, 416);
    }
    c.header("Content-Type", result.contentType);
    c.header("Content-Length", String(result.contentLength));
    c.header(
      "Content-Disposition",
      `${result.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    if (result.contentRange) {
      c.header("Content-Range", result.contentRange);
    }
    return c.body(Buffer.from(result.body), result.status);
  });

  // Member-only reader for private authoring sources (today: the report
  // evidence `report.source.json`). It serves raw bytes to a signed-in member
  // who can already view the exact version; the service decides which names
  // and manifest roles qualify and answers 404 for everything else. This must
  // never be mirrored on public-shares.ts: share tokens expose published
  // deliverables only, never private sources.
  app.get(
    "/artifacts/:id/versions/:versionId/source-files/:fileName",
    async (c) => {
      const session = await requireSession(c);
      if (!session) {
        throw ApiError.unauthorized();
      }
      const result =
        await contentArtifactsService.readArtifactVersionSourceFile({
          workspaceId: requireRouteParam(c, "workspaceId"),
          artifactId: requireRouteParam(c, "id"),
          artifactVersionId: requireRouteParam(c, "versionId"),
          fileName: requireRouteParam(c, "fileName"),
          userId: getSessionUserId(session),
        });
      c.header("Content-Type", "application/json");
      c.header("Content-Length", String(result.bytes.byteLength));
      c.header("Cache-Control", "private, no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Referrer-Policy", "no-referrer");
      return c.body(result.bytes);
    },
  );

  app.get("/artifacts/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.getArtifact({
      artifactVersionId: requestedVersion(c),
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.delete("/artifacts/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.deleteArtifact({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.get("/artifacts/:id/source.json", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    if (requestedVersion(c))
      throw ApiError.validation({
        artifactVersionId: [
          "Versioned authoring sources use an authorized file reader",
        ],
      });
    const result = await contentArtifactsService.getArtifactSourceJson({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header(
      "Cache-Control",
      c.req.query("artifactVersionId")
        ? "private, no-store"
        : "private, max-age=60",
    );
    return c.body(result.body);
  });

  app.get("/artifacts/:id/preview-image", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.getArtifactPreviewImage({
      artifactVersionId: requestedVersion(c),
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header(
      "Cache-Control",
      c.req.query("artifactVersionId")
        ? "private, no-store"
        : "private, max-age=60",
    );
    applyFilePolicy(c, result);
    return c.body(result.body);
  });

  app.get("/artifacts/:id/assets/:fileName", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.getArtifactAsset({
      artifactVersionId: requestedVersion(c),
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      fileName: requireRouteParam(c, "fileName"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `${c.req.query("download") === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header(
      "Cache-Control",
      c.req.query("artifactVersionId")
        ? "private, no-store"
        : "private, max-age=60",
    );
    applyFilePolicy(c, result);
    return c.body(result.body);
  });

  app.get("/artifacts/:id/download", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentArtifactsService.getArtifactFile({
      artifactVersionId: requestedVersion(c),
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header(
      "Cache-Control",
      c.req.query("artifactVersionId")
        ? "private, no-store"
        : "private, max-age=60",
    );
    applyFilePolicy(c, result);
    return c.body(result.body);
  });

  app.get("/artifacts/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await sharingService.getArtifactShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, { share: unwrapShareResult(result) });
  });

  app.post("/artifacts/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = createArtifactShareRequestSchema.safeParse(
      ensureObjectBody(await c.req.json().catch(() => ({}))),
    );
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await sharingService.shareArtifact({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      noindex: parsed.data.noindex,
      expiresAt: parsed.data.expiresAt,
    });

    return ApiResponse.success(c, { share: unwrapShareResult(result) }, 201);
  });

  app.patch("/artifacts/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = updateArtifactShareRequestSchema.safeParse(
      ensureObjectBody(await c.req.json().catch(() => ({}))),
    );
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await sharingService.updateArtifactShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      noindex: parsed.data.noindex,
      expiresAt: parsed.data.expiresAt,
      publicRecordCollections: parsed.data.publicRecordCollections,
    });

    return ApiResponse.success(c, { share: unwrapShareResult(result) });
  });

  app.delete("/artifacts/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await sharingService.revokeArtifactShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      artifactId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    unwrapShareResult(result);
    return ApiResponse.success(c, { ok: true });
  });
}
