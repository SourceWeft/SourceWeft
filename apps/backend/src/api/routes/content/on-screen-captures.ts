import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { currentPageCaptureUploadSchema } from "@sourceweft/contracts";
import {
  CAPTURE_MAX_BYTES,
  uploadCaptureForWaitingCall,
} from "../../../modules/on-screen-context/captures";
import {
  getSessionUserId,
  requireSession,
} from "../../middleware/auth-session";
import { ApiError, ApiResponse } from "../../response/api-response";
import { requireRouteParam } from "./helpers";

/**
 * What the side panel read for a waiting `read_current_page` call (#793 PR 2).
 * The web app uploads the pages here, gets a `captureId`, and resumes the turn
 * with only that id; the page text never rides the resume request.
 */
export function registerOnScreenCaptureRoutes(app: Hono) {
  app.post(
    "/threads/:threadId/on-screen-captures",
    bodyLimit({
      maxSize: CAPTURE_MAX_BYTES,
      onError: () => {
        throw new ApiError(
          413,
          "CAPTURE_TOO_LARGE",
          "The page is larger than the read limit",
        );
      },
    }),
    async (c) => {
      const session = await requireSession(c);
      if (!session) {
        throw ApiError.unauthorized();
      }
      const parsed = currentPageCaptureUploadSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success) {
        // The issue list only: zod's messages could quote the page itself.
        throw ApiError.validation({
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            code: issue.code,
          })),
        });
      }
      const result = await uploadCaptureForWaitingCall({
        workspaceId: requireRouteParam(c, "workspaceId"),
        threadId: requireRouteParam(c, "threadId"),
        userId: getSessionUserId(session),
        ...parsed.data,
      });
      return ApiResponse.success(c, result);
    },
  );
}
