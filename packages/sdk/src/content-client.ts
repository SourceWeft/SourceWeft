import type {
  ArtifactRecordOperation,
  ArtifactRecordRequest,
  ArtifactRecordResult,
  ArtifactRecordScope,
  ArtifactRecordsStatus,
  ArtifactSharedCollectionsResponse,
} from "@sourceweft/contracts/artifact-records";
import type {
  DictationAvailabilityResponse,
  DictationSegmentResponse,
} from "@sourceweft/contracts/dictation";
import type {
  ThreadSourceSelectionResponse,
  UpdateThreadSourceSelectionRequest,
} from "@sourceweft/contracts";
import type {
  ListSavedNotesResponse,
  NoteOriginResponse,
  SavedAnswerNote,
  UpdateNoteContentRequest,
  UpdateNoteContentResponse,
  SourceDiscoveryAvailabilityResponse,
  SourceDiscoveryResponse,
  SourceGuideResponse,
  YouTubeListingRequest,
  YouTubeListingResponse,
} from "@sourceweft/contracts/sources";
import type { ResearchRun } from "@sourceweft/contracts/source-research";
import type {
  RegistryVersionsResponse,
  RegistryVersionDetail,
} from "@sourceweft/contracts";
import type {
  DeriveCardsResponse,
  QuizAttemptListResponse,
  QuizAttemptView,
  ReviewProgressResponse,
  ReviewQueueResponse,
  ReviewRequest,
  ReviewState,
  StartQuizAttempt,
  StudyGenerateRequest,
  StudyOptions,
  SubmitAnswers,
} from "@sourceweft/contracts/study";
import type {
  TableColumnInput,
  TableFreshness,
  TableGenerateRequest,
  TableRegenerateRequest,
  TableSuggestColumnsRequest,
} from "@sourceweft/contracts/table";
import type {
  MarketMcpLocale,
  MarketSkillLocale,
} from "@sourceweft/market-contracts";
import type {
  ThreadRunFailureSummary,
  AddByokModelRequest,
  AddByokModelResponse,
  BulkDeleteSourcesRequest,
  BulkDeleteSourcesResponse,
  CreateArtifactShareRequest,
  UpdateArtifactShareRequest,
  ShareResponse,
  GetShareResponse,
  CreateThreadShareRequest,
  UpdateThreadShareRequest,
  ThreadShare,
  CitationDetailResponse,
  CreateByokCredentialRequest,
  CreateByokCredentialResponse,
  CreateSourceRequest,
  CreateSourceResponse,
  CreateUrlSourceRequest,
  CreateUrlSourceResponse,
  EditThreadRequest,
  EditThreadResponse,
  CreateThreadRequest,
  CreateThreadResponse,
  CreateCustomSkillRequest,
  CreateCustomSkillVersionRequest,
  CustomSkillResponse,
  DeleteArtifactResponse,
  DeleteByokCredentialResponse,
  DeleteByokModelResponse,
  DeleteCustomSkillVersionFileResponse,
  DeleteWorkspaceMcpInstallResponse,
  DeleteSourceResponse,
  DeleteThreadResponse,
  ArchiveThreadRequest,
  ArchiveThreadResponse,
  PinThreadResponse,
  RenameThreadRequest,
  RenameThreadResponse,
  SearchThreadsRequest,
  SearchThreadsResponse,
  DeleteWorkingFileResponse,
  DeleteWorkspaceSkillResponse,
  EnableWorkspaceSkillRequest,
  EnableWorkspaceSkillResponse,
  GetThreadResponse,
  RefreshThreadRequest,
  RefreshThreadResponse,
  ResumeThreadRequest,
  ResumeThreadResponse,
  GetSourceDocumentResponse,
  GetSourceResponse,
  GetArtifactResponse,
  GetArtifactVersionMediaResponse,
  GetSkillCatalogDetailResponse,
  IndexSourceRequest,
  IndexSourceResponse,
  GetWorkingFileResponse,
  GetWorkspaceMarketMcpResponse,
  InstallMarketMcpRequest,
  InstallMarketMcpResponse,
  ListCapabilityCatalogResponse,
  ListArtifactSummariesResponse,
  ListArtifactsResponse,
  ListThreadModelCatalogResponse,
  ListThreadModelSelectorCatalogResponse,
  ListByokProvidersResponse,
  ListByokModelCandidatesResponse,
  ListByokCredentialsResponse,
  ListWorkspaceMarketMcpCategoriesResponse,
  ListWorkspaceMarketMcpCategoryCountsResponse,
  ListWorkspaceMarketMcpResponse,
  ListWorkspaceMcpActionRunsResponse,
  ListWorkspaceMcpInstallsResponse,
  ListWorkspaceMcpRunsResponse,
  ListByokModelsResponse,
  ListSourceMentionsRequest,
  ListSourceMentionsResponse,
  ListSourcesRequest,
  ListSourceStatusesRequest,
  ListSourceStatusesResponse,
  ListSkillCatalogCategoriesResponse,
  ListSkillsCatalogParams,
  OwnerSkillListing,
  ListSkillsCatalogResponse,
  SearchRegistrySkillsResponse,
  ListThreadsRequest,
  ListSourcesResponse,
  ListWorkspaceSkillsResponse,
  ListWorkingFilesResponse,
  PutCustomSkillVersionFileRequest,
  PutCustomSkillVersionFileResponse,
  PutWorkingFileRequest,
  PutWorkingFileResponse,
  ReparseSourceRequest,
  ReparseSourceResponse,
  ResolveByokModelCapabilitiesRequest,
  ResolveByokModelCapabilitiesResponse,
  RetrySourceRequest,
  RetrySourceResponse,
  SourceStatusResponse,
  ListThreadsResponse,
  ListPersonasResponse,
  CreatePersonaRequest,
  UpdatePersonaRequest,
  PersonaResponse,
  DeletePersonaResponse,
  ListChildThreadsResponse,
  StartThreadTurnRequest,
  StartThreadTurnResponse,
  CurrentPageCaptureUpload,
  CurrentPageCaptureUploadResponse,
  EndThreadQuestionsRequest,
  EndThreadQuestionsResponse,
  StreamThreadMode,
  StreamThreadRequest,
  StreamThreadResponse,
  ThreadRunSummary,
  CompleteSourceUploadResponse,
  CreateSourceUploadIntentRequest,
  CreateSourceUploadIntentResponse,
  UploadSourceResponse,
  UpdateWorkspaceMcpInstallRequest,
  UpdateWorkspaceMcpInstallResponse,
  ThreadChatPreferencesBootstrapResponse,
  UpdateThreadChatPreferencesRequest,
  UpdateThreadChatPreferencesResponse,
  UpdateThreadModelSettingsRequest,
  UpdateThreadModelSettingsResponse,
  UpdateThreadVisibilityRequest,
  UpdateThreadVisibilityResponse,
  UpdateCustomSkillVersionRequest,
  ListThreadMessagesResponse,
  ListThreadMessagesRequest,
  UpdateSourceRequest,
  UpdateSourceResponse,
  UpsertWorkspaceMcpCredentialsRequest,
  UpsertWorkspaceMcpCredentialsResponse,
  RetryWorkspaceMcpInstallResponse,
  TestWorkspaceMcpInstallResponse,
  DiscoverWorkspaceMcpToolsResponse,
  WorkspaceMcpOAuthCompletion,
  WorkspaceMcpOAuthStartResponse,
  UpdateWorkspaceSkillRequest,
  UpdateWorkspaceSkillResponse,
} from "@sourceweft/contracts";
import {
  SOURCEWEFT_WEB_RUN_STOP_SUFFIX,
  expandToolCallOutputsFromClient,
} from "@sourceweft/contracts";
import type { ThreadMemoryResponse } from "@sourceweft/contracts/memory";
import { HttpClient } from "./http-client";

/** The stopped run's own state, carried on every stop result. */
export type StoppedThreadRun = {
  id: string;
  idempotencyKey: string;
  status: ThreadRunSummary["status"];
  mode: StreamThreadMode;
};

/**
 * What a stopped run returns: always the run's state (`threadRun`), plus the
 * turn's persisted result when one exists, otherwise empty billing and
 * retrieval.
 */
export type StopThreadRunResponse =
  | (StreamThreadResponse & { threadRun: StoppedThreadRun })
  | {
      threadRun: StoppedThreadRun;
      billing: NonNullable<StreamThreadResponse["billing"]>;
      retrieval: StreamThreadResponse["retrieval"];
    };

/** `?locale=…` when a language is asked for, nothing otherwise. */
function localeQuery(locale: string | undefined) {
  return locale ? `?${new URLSearchParams({ locale }).toString()}` : "";
}

function artifactVersionRecordsPath(
  workspaceId: string,
  artifactId: string,
  artifactVersionId: string,
) {
  return `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/versions/${encode(artifactVersionId)}/records`;
}

function artifactRecordsDataPath(
  workspaceId: string,
  artifactId: string,
  scope: ArtifactRecordScope,
  collection?: string,
  suffix = "",
) {
  const query = new URLSearchParams({ scope });
  if (collection) query.set("collection", collection);
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}/records${suffix}?${query.toString()}`;
}

function encode(value: string) {
  return encodeURIComponent(value);
}

/* ---- Study artifact generation ---------------------------------------- */

export type StudyEstimateResponse = {
  mode: "single" | "mapreduce";
  inputTokensEstimate: number;
  groups: number;
  maxItems: number;
  exceedsLimit: boolean;
};

export type StudyGenerateResponse = {
  artifactId: string;
  versionNo: number;
  status: "pending";
  /** Follows the thread; the requested visibility is not a separate control. */
  visibility: "private" | "workspace";
  /** True when an identical request in the last minutes already opened it. */
  reused: boolean;
};

export type StudyRegenerateRequest = {
  /** Omitted fields come from the current version's recipe. */
  options?: StudyOptions;
  focus?: string;
};

export type StudyRegenerateResponse = {
  artifactId: string;
  versionNo: number;
  status: "pending";
};

export type StudyFreshnessResponse = {
  state: "fresh" | "stale" | "source_deleted";
  changedSourceIds: string[];
  deletedSourceIds: string[];
};

/* ---- Data table generation -------------------------------------------- */

export type TableSuggestColumnsResponse = {
  columns: TableColumnInput[];
};

export type TableEstimateResponse = {
  /** Selected sources, including those that cannot be read yet. */
  sources: number;
  /** Sources that are not indexed yet; their rows will be skipped. */
  skippedSources: number;
  columns: number;
  /** Cells the model has to fill: readable sources × columns. */
  cells: number;
  /** Model calls the fill needs. */
  calls: number;
  inputTokensEstimate: number;
  exceedsLimit: boolean;
};

export type TableGenerateResponse = {
  artifactId: string;
  versionNo: number;
  status: "pending";
  /** Follows the thread; the requested visibility is not a separate control. */
  visibility: "private" | "workspace";
  /** True when an identical request in the last minutes already opened it. */
  reused: boolean;
};

export type TableRegenerateResponse = {
  artifactId: string;
  versionNo: number;
  status: "pending";
};

export type TableFreshnessResponse = TableFreshness;

export class ContentClient {
  constructor(private readonly http: HttpClient) {}

  createSource(workspaceId: string, input: CreateSourceRequest) {
    return this.http.post<CreateSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources`,
      input,
    );
  }

  createUrlSource(workspaceId: string, input: CreateUrlSourceRequest) {
    return this.http.post<CreateUrlSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/url`,
      input,
    );
  }

  listSources(workspaceId: string, input: ListSourcesRequest = {}) {
    const params = new URLSearchParams();
    if (input.view) {
      params.set("view", input.view);
    }
    if (typeof input.includeContent === "boolean") {
      params.set("includeContent", String(input.includeContent));
    }
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    if (input.parentSourceId !== undefined) {
      params.set("parentSourceId", input.parentSourceId ?? "__root");
    }
    if (input.connectorId) {
      params.set("connectorId", input.connectorId);
    }
    if (input.syncRunId) {
      params.set("syncRunId", input.syncRunId);
    }
    if (input.updatedAfter) {
      params.set("updatedAfter", input.updatedAfter);
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";

    return this.http.get<ListSourcesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources${suffix}`,
    );
  }

  listArtifacts(
    workspaceId: string,
    input: { cursor?: string; limit?: number } = {},
  ) {
    const params = new URLSearchParams();
    if (input.limit) {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";

    return this.http.get<ListArtifactsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts${suffix}`,
    );
  }

  listArtifactSummaries(
    workspaceId: string,
    input: { cursor?: string; limit?: number } = {},
  ) {
    const params = new URLSearchParams({ view: "summary" });
    if (input.limit) {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }

    return this.http.get<ListArtifactSummariesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts?${params.toString()}`,
    );
  }

  getArtifactShare(workspaceId: string, artifactId: string) {
    return this.http.get<GetShareResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/share`,
    );
  }

  shareArtifact(
    workspaceId: string,
    artifactId: string,
    input: CreateArtifactShareRequest = {},
  ) {
    return this.http.post<ShareResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/share`,
      input,
    );
  }

  updateArtifactShare(
    workspaceId: string,
    artifactId: string,
    input: UpdateArtifactShareRequest,
  ) {
    return this.http.patch<ShareResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/share`,
      input,
    );
  }

  getThreadShare(workspaceId: string, threadId: string) {
    return this.http.get<{ share: ThreadShare | null }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/share`,
    );
  }

  shareThread(
    workspaceId: string,
    threadId: string,
    input: CreateThreadShareRequest = {},
  ) {
    return this.http.post<{ share: ThreadShare }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/share`,
      input,
    );
  }

  updateThreadShare(
    workspaceId: string,
    threadId: string,
    input: UpdateThreadShareRequest,
  ) {
    return this.http.patch<{ share: ThreadShare }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/share`,
      input,
    );
  }

  revokeThreadShare(workspaceId: string, threadId: string) {
    return this.http.delete<{ revoked: true }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/share`,
    );
  }

  /** Host-side storage call for one rendered artifact version. */
  executeArtifactRecord(
    workspaceId: string,
    artifactId: string,
    request: ArtifactRecordRequest,
  ) {
    return this.http.post<ArtifactRecordResult>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/records`,
      request,
    );
  }

  getArtifactRecordsStatus(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.get<ArtifactRecordsStatus>(
      `${artifactVersionRecordsPath(workspaceId, artifactId, artifactVersionId)}/status`,
    );
  }

  approveArtifactSharedRecords(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.post<{ approvedAt: string }>(
      `${artifactVersionRecordsPath(workspaceId, artifactId, artifactVersionId)}/approval`,
      {},
    );
  }

  revokeArtifactSharedRecords(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.delete<{ revoked: boolean }>(
      `${artifactVersionRecordsPath(workspaceId, artifactId, artifactVersionId)}/approval`,
    );
  }

  grantArtifactSharedRecordsConsent(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.post<{ consented: true }>(
      `${artifactVersionRecordsPath(workspaceId, artifactId, artifactVersionId)}/consent`,
      {},
    );
  }

  reportArtifactPageNavigation(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.post<{ accepted: true }>(
      `${artifactVersionRecordsPath(workspaceId, artifactId, artifactVersionId)}/navigation`,
      {},
    );
  }

  /**
   * Page data as one JSON document. `user` is the caller's own records;
   * `shared` needs the artifact's creator or a workspace admin.
   */
  exportArtifactRecords(
    workspaceId: string,
    artifactId: string,
    scope: ArtifactRecordScope,
    collection?: string,
    signal?: AbortSignal,
  ) {
    return this.http.getBlob(
      artifactRecordsDataPath(
        workspaceId,
        artifactId,
        scope,
        collection,
        "/export",
      ),
      signal,
    );
  }

  /** Deletes the same slice an export would cover and returns how many rows went. */
  clearArtifactRecords(
    workspaceId: string,
    artifactId: string,
    scope: ArtifactRecordScope,
    collection?: string,
  ) {
    return this.http.delete<{ removed: number }>(
      artifactRecordsDataPath(workspaceId, artifactId, scope, collection),
    );
  }

  /** Shared collections (name + record count) an owner may mark public. */
  listArtifactSharedCollections(workspaceId: string, artifactId: string) {
    return this.http.get<ArtifactSharedCollectionsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/records/collections`,
    );
  }

  /** Read-only shared records on a public share; the token is the only grant. */
  executePublicArtifactRecord(
    token: string,
    operation: ArtifactRecordOperation,
  ) {
    return this.http.post<ArtifactRecordResult>(
      `/v1/public/shares/${encode(token)}/records`,
      { operation },
    );
  }

  revokeArtifactShare(workspaceId: string, artifactId: string) {
    return this.http.delete<{ ok: true }>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/share`,
    );
  }

  getArtifact(
    workspaceId: string,
    artifactId: string,
    artifactVersionId?: string,
  ) {
    return this.http.get<GetArtifactResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}${artifactVersionId ? `?artifactVersionId=${encode(artifactVersionId)}` : ""}`,
    );
  }

  getArtifactVersionMedia(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
  ) {
    return this.http.get<GetArtifactVersionMediaResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/versions/${encode(artifactVersionId)}/media`,
    );
  }

  /**
   * Member-only read of a private authoring source (for example
   * `report.source.json`) for one exact version. Resolves to the parsed JSON
   * document; a missing, non-allowlisted or non-viewable file rejects with the
   * 404 `HttpClientError` the API answers. Never available through share links.
   */
  readArtifactVersionSourceFile(
    workspaceId: string,
    artifactId: string,
    artifactVersionId: string,
    fileName: string,
  ): Promise<unknown> {
    return this.http.get<unknown>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}/versions/${encode(artifactVersionId)}/source-files/${encode(fileName)}`,
    );
  }

  deleteArtifact(workspaceId: string, artifactId: string) {
    return this.http.delete<DeleteArtifactResponse>(
      `/v1/workspaces/${encode(workspaceId)}/artifacts/${encode(artifactId)}`,
    );
  }

  listSourceMentions(
    workspaceId: string,
    input: ListSourceMentionsRequest = {},
  ) {
    const params = new URLSearchParams();
    if (input.query) {
      params.set("query", input.query);
    }
    if (input.limit) {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";

    return this.http.get<ListSourceMentionsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/mentions${suffix}`,
    );
  }

  /**
   * Uploads a file in one request. This is the upload method for API and SDK
   * integrations, and the only one they need.
   *
   * One call, no negotiation: an integration never asks the deployment how it
   * is configured before sending a file. `uploadSourceFromBrowser` exists
   * alongside it for our own web client, which can be handed a presigned target
   * the browser writes to directly — that is a first-party optimization, not a
   * better version of this method.
   */
  uploadSource(
    workspaceId: string,
    file: File,
    input: { parentSourceId?: string | null } = {},
  ) {
    const formData = new FormData();
    formData.append("file", file);
    if (input.parentSourceId) {
      formData.append("parentSourceId", input.parentSourceId);
    }

    return this.http.postForm<UploadSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/upload`,
      formData,
    );
  }

  createSourceUploadIntent(
    workspaceId: string,
    input: CreateSourceUploadIntentRequest,
  ) {
    return this.http.post<CreateSourceUploadIntentResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/upload-intent`,
      input,
    );
  }

  completeSourceUpload(workspaceId: string, sourceId: string) {
    return this.http.post<CompleteSourceUploadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/upload-complete`,
      {},
    );
  }

  /**
   * The web client's upload path. Not for API integrations — they call
   * `uploadSource`, which sends the file in a single request.
   *
   * Only a browser needs this: it is the one caller that benefits from keeping
   * a large file off the API process and out of a cross-continent round trip,
   * and the only one for which the deployment's answer can differ. Which path
   * runs is read from the server at call time rather than baked into the
   * client, because a self-hosted install whose bucket has no CORS policy must
   * keep working without rebuilding the frontend: it answers `proxy` and this
   * falls through to `uploadSource`.
   *
   * Both paths return the same shape, so nothing downstream branches on which
   * one ran. When the direct PUT fails the error surfaces as-is: the reserved
   * source row is left to the server's sweep rather than cleaned up from here,
   * because a client that just failed to upload is the one least able to
   * guarantee a follow-up request lands.
   */
  async uploadSourceFromBrowser(
    workspaceId: string,
    file: File,
    input: { parentSourceId?: string | null; signal?: AbortSignal } = {},
  ): Promise<CompleteSourceUploadResponse> {
    const intent = await this.createSourceUploadIntent(workspaceId, {
      fileName: file.name || "upload.bin",
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      parentSourceId: input.parentSourceId ?? null,
    });

    // The deployment, not the caller, decides which path is available. A server
    // that has not been given a CORS-configured bucket answers `proxy`, and the
    // file goes through the API instead — same return shape either way, so the
    // caller never branches on it.
    if (intent.mode === "proxy") {
      return this.uploadSource(workspaceId, file, {
        parentSourceId: input.parentSourceId ?? null,
      });
    }

    const response = await fetch(intent.uploadUrl, {
      method: "PUT",
      // Must match what the server signed, or the store rejects the write.
      headers: { "Content-Type": intent.contentType },
      body: file,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    if (!response.ok) {
      throw new Error(
        `Upload failed with ${response.status} ${response.statusText}`,
      );
    }

    return this.completeSourceUpload(workspaceId, intent.sourceId);
  }

  getSource(workspaceId: string, sourceId: string) {
    return this.http.get<GetSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}`,
    );
  }

  getSourceDocument(workspaceId: string, sourceId: string, documentId: string) {
    return this.http.get<GetSourceDocumentResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/documents/${encode(documentId)}`,
    );
  }

  getSourceDiscoveryAvailability(workspaceId: string) {
    return this.http.get<SourceDiscoveryAvailabilityResponse>(
      `/v1/workspaces/${encode(workspaceId)}/source-discovery`,
    );
  }

  discoverSources(workspaceId: string, topic: string) {
    return this.http.post<SourceDiscoveryResponse>(
      `/v1/workspaces/${encode(workspaceId)}/source-discovery`,
      { topic },
    );
  }

  /** Lists the videos of a YouTube playlist or channel link, for import. */
  listYouTubeCollection(workspaceId: string, input: YouTubeListingRequest) {
    return this.http.post<YouTubeListingResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/youtube/listing`,
      input,
    );
  }

  /** Starts a deep-research run in the background. */
  startResearch(workspaceId: string, topic: string) {
    return this.http.post<{ run: ResearchRun }>(
      `/v1/workspaces/${encode(workspaceId)}/source-research`,
      { topic },
    );
  }

  getResearch(workspaceId: string, id: string) {
    return this.http.get<{ run: ResearchRun }>(
      `/v1/workspaces/${encode(workspaceId)}/source-research/${encode(id)}`,
    );
  }

  listResearch(workspaceId: string) {
    return this.http.get<{ runs: ResearchRun[] }>(
      `/v1/workspaces/${encode(workspaceId)}/source-research`,
    );
  }

  cancelResearch(workspaceId: string, id: string) {
    return this.http.post<{ cancelled: boolean }>(
      `/v1/workspaces/${encode(workspaceId)}/source-research/${encode(id)}/cancel`,
      {},
    );
  }

  /** Saves a `ready` run's report as a note, indexed like any other source. */
  saveResearchNote(workspaceId: string, id: string) {
    return this.http.post<SavedAnswerNote>(
      `/v1/workspaces/${encode(workspaceId)}/source-research/${encode(id)}/save-note`,
      {},
    );
  }

  getNoteOrigin(workspaceId: string, sourceId: string) {
    return this.http.get<NoteOriginResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/note`,
    );
  }

  updateNoteContent(
    workspaceId: string,
    sourceId: string,
    input: UpdateNoteContentRequest,
  ) {
    return this.http.put<UpdateNoteContentResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/note`,
      input,
    );
  }

  listSavedNotes(workspaceId: string, messageIds: string[]) {
    return this.http.post<ListSavedNotesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/messages/notes`,
      { messageIds },
    );
  }

  getSourceGuide(workspaceId: string, sourceId: string) {
    return this.http.get<SourceGuideResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/guide`,
    );
  }

  requestSourceGuide(workspaceId: string, sourceId: string) {
    return this.http.post<SourceGuideResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/guide`,
      {},
    );
  }

  saveAnswerAsNote(workspaceId: string, messageId: string) {
    return this.http.post<SavedAnswerNote>(
      `/v1/workspaces/${encode(workspaceId)}/messages/${encode(messageId)}/note`,
      {},
    );
  }

  getSourceStatus(workspaceId: string, sourceId: string) {
    return this.http.get<SourceStatusResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/status`,
    );
  }

  listSourceStatuses(workspaceId: string, input: ListSourceStatusesRequest) {
    return this.http.post<ListSourceStatusesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/status`,
      input,
    );
  }

  updateSource(
    workspaceId: string,
    sourceId: string,
    input: UpdateSourceRequest,
  ) {
    return this.http.patch<UpdateSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}`,
      input,
    );
  }

  deleteSource(workspaceId: string, sourceId: string) {
    return this.http.delete<DeleteSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}`,
    );
  }

  bulkDeleteSources(workspaceId: string, input: BulkDeleteSourcesRequest) {
    return this.http.post<BulkDeleteSourcesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/bulk-delete`,
      input,
    );
  }

  indexSource(
    workspaceId: string,
    sourceId: string,
    input: IndexSourceRequest = {},
  ) {
    return this.http.post<IndexSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/index`,
      input,
    );
  }

  reparseSource(
    workspaceId: string,
    sourceId: string,
    input: ReparseSourceRequest = {},
  ) {
    return this.http.post<ReparseSourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/reparse`,
      input,
    );
  }

  retrySource(
    workspaceId: string,
    sourceId: string,
    input: RetrySourceRequest = {},
  ) {
    return this.http.post<RetrySourceResponse>(
      `/v1/workspaces/${encode(workspaceId)}/sources/${encode(sourceId)}/retry`,
      input,
    );
  }

  createThread(workspaceId: string, input: CreateThreadRequest = {}) {
    return this.http.post<CreateThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads`,
      input,
    );
  }

  startThreadTurn(workspaceId: string, input: StartThreadTurnRequest) {
    return this.http.post<StartThreadTurnResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/start-turn`,
      input,
    );
  }

  listThreads(workspaceId: string, input: ListThreadsRequest = {}) {
    const params = new URLSearchParams();
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    if (input.archived) {
      params.set("archived", "true");
    }
    if (input.pinned) {
      params.set("pinned", "true");
    }

    const query = params.toString();
    return this.http.get<ListThreadsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads${query ? `?${query}` : ""}`,
    );
  }

  listThreadMessages(
    workspaceId: string,
    threadId: string,
    input: ListThreadMessagesRequest = {},
  ) {
    const params = new URLSearchParams();
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    if (input.after) {
      params.set("after", input.after);
    }
    if (input.include) {
      params.set("include", input.include);
    }

    const query = params.toString();
    // The API sends repeated tool-call output state once per message; restore
    // the stored shape so callers read every output as persisted.
    return this.http
      .get<ListThreadMessagesResponse>(
        `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/messages${query ? `?${query}` : ""}`,
      )
      .then((page) => ({
        ...page,
        items: page.items.map((message) => ({
          ...message,
          metadata: expandToolCallOutputsFromClient(message.metadata),
        })),
      }));
  }

  getActiveThreadRun(workspaceId: string, threadId: string) {
    return this.http.get<{
      latestFailure?: ThreadRunFailureSummary | null;
      threadRun: {
        id: string;
        idempotencyKey: string;
        status:
          "queued" | "running" | "cancel_requested" | "waiting_for_approval";
        mode: "send" | "refresh" | "edit" | "resume";
        userId: string;
        userMessageId: string | null;
        assistantMessageId: string | null;
        approvalRequestedAt?: string | null;
        approvalExpiresAt?: string | null;
      } | null;
    }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/active-run`,
    );
  }

  /** End a turn parked on an `askUser` question, without continuing it. */
  endThreadQuestions(
    workspaceId: string,
    threadId: string,
    input: EndThreadQuestionsRequest,
  ) {
    return this.http.post<EndThreadQuestionsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/questions/end`,
      input,
    );
  }

  /**
   * Store what the side panel read for a waiting `read_current_page` call
   * (#793). The resume that follows carries only the returned id.
   */
  uploadOnScreenCapture(
    workspaceId: string,
    threadId: string,
    input: CurrentPageCaptureUpload,
  ) {
    return this.http.post<CurrentPageCaptureUploadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/on-screen-captures`,
      input,
    );
  }

  sendThreadTyping(workspaceId: string, threadId: string, typing: boolean) {
    return this.http.post<{ ok: true }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/typing`,
      { typing },
    );
  }

  resolveThreadPresenceIdentities(
    workspaceId: string,
    threadId: string,
    userIds: string[],
  ) {
    return this.http.post<{
      identities: {
        userId: string;
        name: string | null;
        image: string | null;
        isGuest: boolean;
      }[];
    }>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/presence/identities`,
      { userIds },
    );
  }

  listWorkingFiles(workspaceId: string, threadId: string) {
    return this.http.get<ListWorkingFilesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files`,
    );
  }

  getWorkingFile(workspaceId: string, threadId: string, path: string) {
    return this.http.get<GetWorkingFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files/content?path=${encode(path)}`,
    );
  }

  putWorkingFile(
    workspaceId: string,
    threadId: string,
    path: string,
    input: PutWorkingFileRequest,
  ) {
    return this.http.put<PutWorkingFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files/content?path=${encode(path)}`,
      input,
    );
  }

  deleteWorkingFile(workspaceId: string, threadId: string, path: string) {
    return this.http.delete<DeleteWorkingFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files?path=${encode(path)}`,
    );
  }

  readFileBlob(
    workspaceId: string,
    threadId: string,
    path: string,
    signal?: AbortSignal,
  ) {
    return this.http.getBlob(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files/bytes?path=${encode(path)}`,
      signal,
    );
  }

  uploadFileBytes(
    workspaceId: string,
    threadId: string,
    path: string,
    file: Blob,
    expectedRevision?: string,
  ) {
    return this.http.putBytes<PutWorkingFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/files/bytes?path=${encode(path)}`,
      file,
      expectedRevision,
    );
  }

  getThreadSourceSelection(workspaceId: string, threadId: string) {
    return this.http.get<ThreadSourceSelectionResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/source-selection`,
    );
  }

  updateThreadSourceSelection(
    workspaceId: string,
    threadId: string,
    input: UpdateThreadSourceSelectionRequest,
  ) {
    return this.http.put<ThreadSourceSelectionResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/source-selection`,
      input,
    );
  }

  listPersonas(workspaceId: string) {
    return this.http.get<ListPersonasResponse>(
      `/v1/workspaces/${encode(workspaceId)}/personas`,
    );
  }

  createPersona(workspaceId: string, input: CreatePersonaRequest) {
    return this.http.post<PersonaResponse>(
      `/v1/workspaces/${encode(workspaceId)}/personas`,
      input,
    );
  }

  updatePersona(
    workspaceId: string,
    personaId: string,
    input: UpdatePersonaRequest,
  ) {
    return this.http.patch<PersonaResponse>(
      `/v1/workspaces/${encode(workspaceId)}/personas/${encode(personaId)}`,
      input,
    );
  }

  deletePersona(workspaceId: string, personaId: string) {
    return this.http.delete<DeletePersonaResponse>(
      `/v1/workspaces/${encode(workspaceId)}/personas/${encode(personaId)}`,
    );
  }

  listChildThreads(workspaceId: string, threadId: string) {
    return this.http.get<ListChildThreadsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/children`,
    );
  }

  getThread(workspaceId: string, threadId: string) {
    return this.http.get<GetThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}`,
    );
  }

  deleteThread(workspaceId: string, threadId: string) {
    return this.http.delete<DeleteThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}`,
    );
  }

  updateThreadModelSettings(
    workspaceId: string,
    threadId: string,
    input: UpdateThreadModelSettingsRequest,
  ) {
    return this.http.patch<UpdateThreadModelSettingsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/model-settings`,
      input,
    );
  }

  updateThreadChatPreferences(
    workspaceId: string,
    threadId: string,
    input: UpdateThreadChatPreferencesRequest,
  ) {
    return this.http.patch<UpdateThreadChatPreferencesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/chat-preferences`,
      input,
    );
  }

  archiveThread(
    workspaceId: string,
    threadId: string,
    input: ArchiveThreadRequest,
  ) {
    return this.http.patch<ArchiveThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/archive`,
      input,
    );
  }

  renameThread(
    workspaceId: string,
    threadId: string,
    input: RenameThreadRequest,
  ) {
    return this.http.patch<RenameThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/title`,
      input,
    );
  }

  /** Turns long-term memory on or off for a chat; its creator only. */
  setThreadMemory(workspaceId: string, threadId: string, enabled: boolean) {
    return this.http.put<ThreadMemoryResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/memory`,
      { enabled },
    );
  }

  pinThread(workspaceId: string, threadId: string) {
    return this.http.put<PinThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/pin`,
      {},
    );
  }

  unpinThread(workspaceId: string, threadId: string) {
    return this.http.delete<PinThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/pin`,
    );
  }

  /** Downloads a chat as Markdown, or as a zip when it has images. */
  exportThread(
    workspaceId: string,
    threadId: string,
    input: { locale: string; timeZone: string },
  ) {
    const params = new URLSearchParams({
      locale: input.locale,
      timeZone: input.timeZone,
    });
    return this.http.getDownload(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/export?${params.toString()}`,
    );
  }

  searchThreads(workspaceId: string, input: SearchThreadsRequest) {
    const params = new URLSearchParams({ q: input.q });
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    return this.http.get<SearchThreadsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/search?${params.toString()}`,
    );
  }

  updateThreadVisibility(
    workspaceId: string,
    threadId: string,
    input: UpdateThreadVisibilityRequest,
  ) {
    return this.http.patch<UpdateThreadVisibilityResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/visibility`,
      input,
    );
  }

  getInitialChatPreferences(workspaceId: string) {
    return this.http.get<ThreadChatPreferencesBootstrapResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/chat-preferences/bootstrap`,
    );
  }

  listThreadModelCatalog(workspaceId: string) {
    return this.http.get<ListThreadModelCatalogResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/models`,
    );
  }

  listThreadModelSelectorCatalog(workspaceId: string) {
    return this.http.get<ListThreadModelSelectorCatalogResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/models?view=selector`,
    );
  }

  listCapabilityCatalog(workspaceId: string) {
    return this.http.get<ListCapabilityCatalogResponse>(
      `/v1/workspaces/${encode(workspaceId)}/capabilities/catalog`,
    );
  }

  listByokProviders(workspaceId: string) {
    return this.http.get<ListByokProvidersResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-providers`,
    );
  }

  /**
   * One page of the skills catalog. The first page (no `cursor`) carries every
   * builtin and workspace/team skill plus the first `limit` community skills;
   * pass the returned `nextCursor` back to get the next page of community
   * skills, until it is null.
   */
  listSkillsCatalog(workspaceId: string, params: ListSkillsCatalogParams = {}) {
    const search = new URLSearchParams();
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.cursor) search.set("cursor", params.cursor);
    if (params.q) search.set("q", params.q);
    if (params.category) search.set("category", params.category);
    if (params.trust) search.set("trust", params.trust);
    if (params.capability) search.set("capability", params.capability);
    if (params.installed) search.set("installed", params.installed);
    if (params.sort) search.set("sort", params.sort);
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.http.get<ListSkillsCatalogResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog${suffix}`,
    );
  }

  /**
   * Whether a community skill the caller imported may be on the public market.
   * Rejects with 404 for a skill that is not theirs.
   */
  getOwnerSkillListing(workspaceId: string, catalogId: string) {
    return this.http.get<OwnerSkillListing>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/${encode(catalogId)}/listing`,
    );
  }

  setOwnerSkillListing(
    workspaceId: string,
    catalogId: string,
    listed: boolean,
  ) {
    return this.http.put<OwnerSkillListing>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/${encode(catalogId)}/listing`,
      { listed },
    );
  }

  /**
   * The market's categories, each with how many community skills it holds,
   * named in `locale` (English when omitted).
   */
  listSkillCatalogCategories(
    workspaceId: string,
    options: { locale?: MarketSkillLocale } = {},
  ) {
    return this.http.get<ListSkillCatalogCategoriesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/categories${localeQuery(options.locale)}`,
    );
  }

  listWorkspaceSkills(workspaceId: string) {
    return this.http.get<ListWorkspaceSkillsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills`,
    );
  }

  searchSkillRegistry(workspaceId: string, query: string) {
    return this.http.get<SearchRegistrySkillsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/registry/search?q=${encodeURIComponent(query)}`,
    );
  }

  /**
   * Start an asynchronous import of a GitHub skill source. Resolves as soon as
   * the import is queued — poll `getSkillSubmission` for progress and results.
   * Re-submitting a source that is still importing returns that same record.
   */
  createSkillSubmission(
    workspaceId: string,
    input: import("@sourceweft/contracts").CreateSkillSubmissionRequest,
  ) {
    return this.http.post<
      import("@sourceweft/contracts").SkillSubmissionResponse
    >(
      `/v1/workspaces/${encode(workspaceId)}/skills/registry/submissions`,
      input,
    );
  }

  /** The caller's own imports in this workspace, newest first. */
  listSkillSubmissions(
    workspaceId: string,
    params: { limit?: number; cursor?: string } = {},
  ) {
    const search = new URLSearchParams();
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.cursor) search.set("cursor", params.cursor);
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.http.get<
      import("@sourceweft/contracts").ListSkillSubmissionsResponse
    >(
      `/v1/workspaces/${encode(workspaceId)}/skills/registry/submissions${suffix}`,
    );
  }

  getSkillSubmission(workspaceId: string, submissionId: string) {
    return this.http.get<
      import("@sourceweft/contracts").SkillSubmissionResponse
    >(
      `/v1/workspaces/${encode(workspaceId)}/skills/registry/submissions/${encode(submissionId)}`,
    );
  }

  /** Re-queue a `failed` import; anything else answers 409. */
  retrySkillSubmission(workspaceId: string, submissionId: string) {
    return this.http.post<
      import("@sourceweft/contracts").SkillSubmissionResponse
    >(
      `/v1/workspaces/${encode(workspaceId)}/skills/registry/submissions/${encode(submissionId)}/retry`,
      {},
    );
  }

  listRegistryVersions(
    workspaceId: string,
    catalogId: string,
    cursor?: string,
  ) {
    return this.http.get<RegistryVersionsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/${encode(catalogId)}/versions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
  }
  getRegistryVersion(
    workspaceId: string,
    catalogId: string,
    versionId: string,
  ) {
    return this.http.get<RegistryVersionDetail>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/${encode(catalogId)}/versions/${encode(versionId)}`,
    );
  }
  switchRegistryVersion(
    workspaceId: string,
    workspaceSkillId: string,
    skillVersionId: string,
    options?: { acknowledgeEscalation?: boolean },
  ) {
    return this.http.put<{
      workspaceSkill: import("@sourceweft/contracts").WorkspaceSkill;
    }>(
      `/v1/workspaces/${encode(workspaceId)}/skills/${encode(workspaceSkillId)}/version`,
      {
        skillVersionId,
        ...(options?.acknowledgeEscalation
          ? { acknowledgeEscalation: true }
          : {}),
      },
    );
  }

  /** Same shape as `getSkillCatalogDetail`, addressed by the skill's slug. */
  getSkillCatalogDetailBySlug(workspaceId: string, slug: string) {
    return this.http.get<GetSkillCatalogDetailResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/by-slug/${encode(slug)}`,
    );
  }

  getSkillCatalogDetail(workspaceId: string, catalogId: string) {
    return this.http.get<GetSkillCatalogDetailResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/catalog/${encode(catalogId)}`,
    );
  }

  enableWorkspaceSkill(
    workspaceId: string,
    input: EnableWorkspaceSkillRequest,
  ) {
    return this.http.post<EnableWorkspaceSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills`,
      input,
    );
  }

  updateWorkspaceSkill(
    workspaceId: string,
    workspaceSkillId: string,
    input: UpdateWorkspaceSkillRequest,
  ) {
    return this.http.patch<UpdateWorkspaceSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/${encode(workspaceSkillId)}`,
      input,
    );
  }

  deleteWorkspaceSkill(workspaceId: string, workspaceSkillId: string) {
    return this.http.delete<DeleteWorkspaceSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/${encode(workspaceSkillId)}`,
    );
  }

  createCustomSkill(workspaceId: string, input: CreateCustomSkillRequest) {
    return this.http.post<CustomSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom`,
      input,
    );
  }

  createCustomSkillVersion(
    workspaceId: string,
    skillId: string,
    input: CreateCustomSkillVersionRequest,
  ) {
    return this.http.post<CustomSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom/${encode(skillId)}/versions`,
      input,
    );
  }

  updateCustomSkillVersion(
    workspaceId: string,
    skillId: string,
    versionId: string,
    input: UpdateCustomSkillVersionRequest,
  ) {
    return this.http.patch<CustomSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom/${encode(skillId)}/versions/${encode(versionId)}`,
      input,
    );
  }

  putCustomSkillVersionFile(
    workspaceId: string,
    skillId: string,
    versionId: string,
    path: string,
    input: PutCustomSkillVersionFileRequest,
  ) {
    return this.http.put<PutCustomSkillVersionFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom/${encode(skillId)}/versions/${encode(versionId)}/files/${path.split("/").map(encode).join("/")}`,
      input,
    );
  }

  deleteCustomSkillVersionFile(
    workspaceId: string,
    skillId: string,
    versionId: string,
    path: string,
  ) {
    return this.http.delete<DeleteCustomSkillVersionFileResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom/${encode(skillId)}/versions/${encode(versionId)}/files/${path.split("/").map(encode).join("/")}`,
    );
  }

  publishCustomSkillVersion(
    workspaceId: string,
    skillId: string,
    versionId: string,
  ) {
    return this.http.post<CustomSkillResponse>(
      `/v1/workspaces/${encode(workspaceId)}/skills/custom/${encode(skillId)}/versions/${encode(versionId)}/publish`,
      {},
    );
  }

  listWorkspaceMarketMcp(
    workspaceId: string,
    params?: {
      query?: string;
      includeDesktopOnly?: boolean;
      desktopOnly?: boolean;
      /** Comma-separated category slugs, matching any selected category. */
      category?: string;
      limit?: number;
      cursor?: string;
      /** Language of each item's `aiSummary`; English when omitted. */
      locale?: MarketMcpLocale;
    },
  ) {
    const search = new URLSearchParams();
    if (params?.query) search.set("query", params.query);
    if (typeof params?.includeDesktopOnly === "boolean")
      search.set("includeDesktopOnly", String(params.includeDesktopOnly));
    if (typeof params?.desktopOnly === "boolean")
      search.set("desktopOnly", String(params.desktopOnly));
    if (params?.category) search.set("category", params.category);
    if (params?.limit) search.set("limit", String(params.limit));
    if (params?.cursor) search.set("cursor", params.cursor);
    if (params?.locale) search.set("locale", params.locale);
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.http.get<ListWorkspaceMarketMcpResponse>(
      `/v1/workspaces/${encode(workspaceId)}/market/mcp${suffix}`,
    );
  }

  /** The MCP categories, named in `locale` (English when omitted). */
  listWorkspaceMarketMcpCategories(
    workspaceId: string,
    options: { locale?: MarketMcpLocale } = {},
  ) {
    return this.http.get<ListWorkspaceMarketMcpCategoriesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/market/mcp/categories${localeQuery(options.locale)}`,
    );
  }

  getWorkspaceMarketMcpCategoryCounts(
    workspaceId: string,
    params?: {
      query?: string;
      includeDesktopOnly?: boolean;
      desktopOnly?: boolean;
    },
  ) {
    const search = new URLSearchParams();
    if (params?.query) search.set("query", params.query);
    if (typeof params?.includeDesktopOnly === "boolean")
      search.set("includeDesktopOnly", String(params.includeDesktopOnly));
    if (typeof params?.desktopOnly === "boolean")
      search.set("desktopOnly", String(params.desktopOnly));
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.http.get<ListWorkspaceMarketMcpCategoryCountsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/market/mcp/category-counts${suffix}`,
    );
  }

  /**
   * One market server for the workspace: the public detail (its AI overview
   * in `locale`, English when omitted or missing) and the workspace's install.
   */
  getWorkspaceMarketMcp(
    workspaceId: string,
    identifier: string,
    options: { locale?: MarketMcpLocale } = {},
  ) {
    const suffix = options.locale
      ? `?${new URLSearchParams({ locale: options.locale }).toString()}`
      : "";
    return this.http.get<GetWorkspaceMarketMcpResponse>(
      `/v1/workspaces/${encode(workspaceId)}/market/mcp/${encode(identifier)}${suffix}`,
    );
  }

  installMarketMcp(
    workspaceId: string,
    identifier: string,
    input: InstallMarketMcpRequest = {},
  ) {
    return this.http.post<InstallMarketMcpResponse>(
      `/v1/workspaces/${encode(workspaceId)}/market/mcp/${encode(identifier)}/install`,
      input,
    );
  }

  listWorkspaceMcpInstalls(workspaceId: string) {
    return this.http.get<ListWorkspaceMcpInstallsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs`,
    );
  }

  listWorkspaceMcpRuns(
    workspaceId: string,
    input: { cursor?: string | null; limit?: number } = {},
  ) {
    const params = new URLSearchParams();
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    return this.http.get<ListWorkspaceMcpRunsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-runs${suffix}`,
    );
  }

  listWorkspaceMcpActionRuns(
    workspaceId: string,
    input: { cursor?: string | null; limit?: number } = {},
  ) {
    const params = new URLSearchParams();
    if (input.cursor) {
      params.set("cursor", input.cursor);
    }
    if (typeof input.limit === "number") {
      params.set("limit", String(input.limit));
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    return this.http.get<ListWorkspaceMcpActionRunsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-action-runs${suffix}`,
    );
  }

  updateWorkspaceMcpInstall(
    workspaceId: string,
    installId: string,
    input: UpdateWorkspaceMcpInstallRequest,
  ) {
    return this.http.patch<UpdateWorkspaceMcpInstallResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}`,
      input,
    );
  }

  deleteWorkspaceMcpInstall(workspaceId: string, installId: string) {
    return this.http.delete<DeleteWorkspaceMcpInstallResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}`,
    );
  }

  upsertWorkspaceMcpCredentials(
    workspaceId: string,
    installId: string,
    input: UpsertWorkspaceMcpCredentialsRequest,
  ) {
    return this.http.post<UpsertWorkspaceMcpCredentialsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}/credentials`,
      input,
    );
  }

  testWorkspaceMcpInstall(workspaceId: string, installId: string) {
    return this.http.post<TestWorkspaceMcpInstallResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}/test`,
      {},
    );
  }

  retryWorkspaceMcpInstall(workspaceId: string, installId: string) {
    return this.http.post<RetryWorkspaceMcpInstallResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}/retry`,
      {},
    );
  }

  authorizeWorkspaceMcpOAuth(
    workspaceId: string,
    installId: string,
    options: { returnTo?: string; signal?: AbortSignal } = {},
  ) {
    return this.http.post<WorkspaceMcpOAuthStartResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}/oauth/authorize`,
      options.returnTo ? { returnTo: options.returnTo } : {},
      { signal: options.signal },
    );
  }

  /** Resolve the completion reference the OAuth callback put in the URL. */
  getWorkspaceMcpOAuthCompletion(ref: string) {
    return this.http.get<WorkspaceMcpOAuthCompletion>(
      `/v1/mcp/oauth/completions/${encode(ref)}`,
    );
  }

  /** The signed-in member's own tool list for an install; nothing is stored. */
  discoverWorkspaceMcpTools(
    workspaceId: string,
    installId: string,
    options: { signal?: AbortSignal } = {},
  ) {
    return this.http.post<DiscoverWorkspaceMcpToolsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/mcp-installs/${encode(installId)}/discover-tools`,
      {},
      { signal: options.signal },
    );
  }

  listByokCredentials(workspaceId: string) {
    return this.http.get<ListByokCredentialsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-credentials`,
    );
  }

  createByokCredential(
    workspaceId: string,
    input: CreateByokCredentialRequest,
  ) {
    return this.http.post<CreateByokCredentialResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-credentials`,
      input,
    );
  }

  deleteByokCredential(workspaceId: string, credentialId: string) {
    return this.http.delete<DeleteByokCredentialResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-credentials/${encode(credentialId)}`,
    );
  }

  listByokModelCandidates(workspaceId: string, credentialId: string) {
    return this.http.get<ListByokModelCandidatesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-credentials/${encode(credentialId)}/models`,
    );
  }

  resolveByokModelCapabilities(
    workspaceId: string,
    input: ResolveByokModelCapabilitiesRequest,
  ) {
    return this.http.post<ResolveByokModelCapabilitiesResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-model-capabilities`,
      input,
    );
  }

  addByokModel(workspaceId: string, input: AddByokModelRequest) {
    return this.http.post<AddByokModelResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-models`,
      input,
    );
  }

  listByokModels(workspaceId: string, input: { credentialId?: string } = {}) {
    const params = new URLSearchParams();
    if (input.credentialId) {
      params.set("credentialId", input.credentialId);
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    return this.http.get<ListByokModelsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-models${suffix}`,
    );
  }

  deleteByokModel(workspaceId: string, modelId: string) {
    return this.http.delete<DeleteByokModelResponse>(
      `/v1/workspaces/${encode(workspaceId)}/model-gateway/byok-models/${encode(modelId)}`,
    );
  }

  getCitationDetail(workspaceId: string, messageId: string, rank: number) {
    return this.http.get<CitationDetailResponse>(
      `/v1/workspaces/${encode(workspaceId)}/messages/${encode(messageId)}/citations/${encode(String(rank))}`,
    );
  }

  streamThread(
    workspaceId: string,
    threadId: string,
    input: StreamThreadRequest,
  ) {
    return this.http.post<StreamThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/stream`,
      {
        ...input,
        stream: false,
      },
    );
  }

  refreshThread(
    workspaceId: string,
    threadId: string,
    input: RefreshThreadRequest = {},
  ) {
    return this.http.post<RefreshThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/stream`,
      {
        ...input,
        mode: "refresh",
        stream: false,
      },
    );
  }

  resumeThread(
    workspaceId: string,
    threadId: string,
    input: ResumeThreadRequest,
  ) {
    return this.http.post<ResumeThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/stream`,
      {
        ...input,
        mode: "resume",
        stream: false,
      },
    );
  }

  /**
   * Stop a durable chat run by its idempotency key (the run's own key, without
   * the `:stop` suffix). Idempotent: stopping an already-finished run returns
   * its result. `threadRun.status` is the run's terminal status (`cancelled`,
   * or how it finished). See the stop contract next to
   * `SOURCEWEFT_WEB_RUN_STOP_SUFFIX`.
   */
  stopThreadRun(workspaceId: string, threadId: string, runKey: string) {
    return this.http.post<StopThreadRunResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/stream`,
      {
        idempotencyKey: `${runKey}${SOURCEWEFT_WEB_RUN_STOP_SUFFIX}`,
        stream: false,
      },
    );
  }

  editThread(workspaceId: string, threadId: string, input: EditThreadRequest) {
    return this.http.post<EditThreadResponse>(
      `/v1/workspaces/${encode(workspaceId)}/threads/${encode(threadId)}/stream`,
      {
        ...input,
        mode: "edit",
        stream: false,
      },
    );
  }

  /* ---- Dictation --------------------------------------------------------- */

  getDictationAvailability(workspaceId: string) {
    return this.http.get<DictationAvailabilityResponse>(
      `/v1/workspaces/${encode(workspaceId)}/dictation`,
    );
  }

  transcribeDictationSegment(
    workspaceId: string,
    input: {
      sessionId: string;
      seq: number;
      wav: Uint8Array;
      signal?: AbortSignal;
    },
  ) {
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([input.wav.slice()], { type: "audio/wav" }),
      "segment.wav",
    );
    formData.append("sessionId", input.sessionId);
    formData.append("seq", String(input.seq));

    return this.http.postForm<DictationSegmentResponse>(
      `/v1/workspaces/${encode(workspaceId)}/dictation/segments`,
      formData,
      { signal: input.signal },
    );
  }

  /* ---- Study artifact generation -------------------------------------- */

  /** Size of a study generation, without calling a model. */
  estimateStudy(workspaceId: string, input: StudyGenerateRequest) {
    return this.http.post<StudyEstimateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/estimate`,
      input,
    );
  }

  /** Opens a pending study artifact and queues its generation (202). */
  generateStudyArtifact(workspaceId: string, input: StudyGenerateRequest) {
    return this.http.post<StudyGenerateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts`,
      input,
    );
  }

  /** Queues the next version of a ready study artifact (202). */
  regenerateStudyArtifact(
    workspaceId: string,
    artifactId: string,
    input: StudyRegenerateRequest = {},
  ) {
    return this.http.post<StudyRegenerateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/regenerate`,
      input,
    );
  }

  /** Whether the sources of the current version changed since it was made. */
  getStudyFreshness(workspaceId: string, artifactId: string) {
    return this.http.get<StudyFreshnessResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/freshness`,
    );
  }

  /* ---- Data table generation ------------------------------------------ */

  /** Proposes columns from the sources' summaries; the requester pays (200). */
  suggestTableColumns(workspaceId: string, input: TableSuggestColumnsRequest) {
    return this.http.post<TableSuggestColumnsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/tables/columns/suggest`,
      input,
    );
  }

  /** Size of a table generation, without calling a model. */
  estimateTable(workspaceId: string, input: TableGenerateRequest) {
    return this.http.post<TableEstimateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/tables/estimate`,
      input,
    );
  }

  /** Opens a pending table and queues its generation (202). */
  generateTable(workspaceId: string, input: TableGenerateRequest) {
    return this.http.post<TableGenerateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/tables/artifacts`,
      input,
    );
  }

  /** Queues the next version of a ready table (202); left-out fields keep the recipe. */
  regenerateTable(
    workspaceId: string,
    artifactId: string,
    input: TableRegenerateRequest = {},
  ) {
    return this.http.post<TableRegenerateResponse>(
      `/v1/workspaces/${encode(workspaceId)}/tables/artifacts/${encode(artifactId)}/regenerate`,
      input,
    );
  }

  /** Whether the sources of the current version changed since it was made, row by row. */
  getTableFreshness(workspaceId: string, artifactId: string) {
    return this.http.get<TableFreshnessResponse>(
      `/v1/workspaces/${encode(workspaceId)}/tables/artifacts/${encode(artifactId)}/freshness`,
    );
  }

  /* Study learning state (flashcard review, quiz attempts) --------------- */

  getStudyReviewQueue(
    workspaceId: string,
    input: { limit?: number; artifactId?: string } = {},
  ) {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.artifactId) query.set("artifactId", input.artifactId);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return this.http.get<ReviewQueueResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/review/queue${suffix}`,
    );
  }

  /** Current version by default; name one with `artifactVersionId` or `versionNo`. */
  getStudyReviewProgress(
    workspaceId: string,
    artifactId: string,
    version: { artifactVersionId?: string; versionNo?: number } = {},
  ) {
    const query = new URLSearchParams();
    if (version.artifactVersionId) {
      query.set("artifactVersionId", version.artifactVersionId);
    }
    if (version.versionNo !== undefined) {
      query.set("versionNo", String(version.versionNo));
    }
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return this.http.get<ReviewProgressResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/progress${suffix}`,
    );
  }

  gradeStudyCard(
    workspaceId: string,
    artifactId: string,
    input: ReviewRequest,
  ) {
    return this.http.post<ReviewState>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/review`,
      input,
    );
  }

  startStudyQuizAttempt(
    workspaceId: string,
    artifactId: string,
    input: StartQuizAttempt,
  ) {
    return this.http.post<QuizAttemptView>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/quiz/attempts`,
      input,
    );
  }

  /** Newest first; with `artifactVersionId`, only the attempts at that version. */
  listStudyQuizAttempts(
    workspaceId: string,
    artifactId: string,
    version: { artifactVersionId?: string } = {},
  ) {
    const query = new URLSearchParams();
    if (version.artifactVersionId) {
      query.set("artifactVersionId", version.artifactVersionId);
    }
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return this.http.get<QuizAttemptListResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/artifacts/${encode(artifactId)}/quiz/attempts${suffix}`,
    );
  }

  saveStudyQuizAnswers(
    workspaceId: string,
    attemptId: string,
    input: SubmitAnswers,
  ) {
    return this.http.put<QuizAttemptView>(
      `/v1/workspaces/${encode(workspaceId)}/study/quiz/attempts/${encode(attemptId)}`,
      input,
    );
  }

  deriveStudyCardsFromAttempt(workspaceId: string, attemptId: string) {
    return this.http.post<DeriveCardsResponse>(
      `/v1/workspaces/${encode(workspaceId)}/study/quiz/attempts/${encode(attemptId)}/derive-cards`,
      {},
    );
  }
}
