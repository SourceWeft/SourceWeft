import type { ApiErrorResponse } from "@sourceweft/contracts";

export type HttpClientOptions = {
  baseUrl: string;
  getToken?: () => string | undefined | Promise<string | undefined>;
  credentials?: RequestCredentials;
  getHeaders?: (path: string) => Promise<Record<string, string>>;
};

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (!value || typeof value !== "object") {
    return false;
  }

  const maybe = value as Record<string, unknown>;
  return typeof maybe.code === "string" && typeof maybe.message === "string";
}

function toObjectDetails(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  return value as Record<string, unknown>;
}

export class HttpClientError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(input: {
    message: string;
    status: number;
    statusText: string;
    code: string;
    details?: Record<string, unknown>;
  }) {
    super(input.message);
    this.name = "HttpClientError";
    this.status = input.status;
    this.statusText = input.statusText;
    this.code = input.code;
    this.details = input.details;
  }
}

/** `filename*` (RFC 5987, UTF-8) wins over the plain `filename`. */
function parseContentDispositionFileName(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  if (extended) {
    try {
      return decodeURIComponent(extended.trim());
    } catch {
      // Fall through to the plain name.
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/i.exec(header);
  const name = (plain?.[1] ?? plain?.[2])?.trim();
  return name ? name : null;
}

export class HttpClient {
  private readonly baseUrl: string;
  private readonly getToken?: () =>
    string | undefined | Promise<string | undefined>;
  private readonly credentials?: RequestCredentials;
  private readonly getHeaders?: HttpClientOptions["getHeaders"];

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.getToken = options.getToken;
    this.credentials = options.credentials;
    this.getHeaders = options.getHeaders;
  }

  async get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: "GET" });
  }

  async post<T>(
    path: string,
    body?: unknown,
    options: { signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        "content-type": "application/json",
      },
      signal: options.signal,
    });
  }

  async postForm<T>(
    path: string,
    body: FormData,
    options: { signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      body,
      signal: options.signal,
    });
  }

  async patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "PATCH",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        "content-type": "application/json",
      },
    });
  }

  async put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "PUT",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        "content-type": "application/json",
      },
    });
  }

  async delete<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "DELETE",
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }),
    });
  }

  async getBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    return (
      await this.response(path, { method: "GET", signal, cache: "no-store" })
    ).blob();
  }

  /** A file download: its bytes and the name the server suggests, if any. */
  async getDownload(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; fileName: string | null }> {
    const response = await this.response(path, {
      method: "GET",
      signal,
      cache: "no-store",
    });
    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(
        response.headers.get("content-disposition"),
      ),
    };
  }

  async putBytes<T>(
    path: string,
    body: Blob,
    expectedRevision?: string,
  ): Promise<T> {
    return this.request<T>(path, {
      method: "PUT",
      body,
      headers: {
        "content-type": body.type || "application/octet-stream",
        ...(expectedRevision ? { "if-match": `"${expectedRevision}"` } : {}),
      },
    });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    return (await (await this.response(path, init)).json()) as T;
  }

  private async response(path: string, init: RequestInit): Promise<Response> {
    const url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    const token = await this.getToken?.();
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(
      (await this.getHeaders?.(path)) ?? {},
    ))
      headers.set(key, value);
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }

    const response = await fetch(url, {
      ...init,
      headers,
      credentials: this.credentials,
    });

    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    return response;
  }

  private async toHttpError(response: Response): Promise<HttpClientError> {
    let payload: unknown;
    let rawText = "";

    try {
      rawText = await response.text();
      payload = rawText ? (JSON.parse(rawText) as unknown) : undefined;
    } catch {
      payload = undefined;
    }

    if (isApiErrorResponse(payload)) {
      return new HttpClientError({
        status: response.status,
        statusText: response.statusText,
        code: payload.code,
        message: payload.message,
        details: payload.details,
      });
    }

    const fallbackMessage =
      rawText ||
      response.statusText ||
      `Request failed with status ${response.status}`;

    return new HttpClientError({
      status: response.status,
      statusText: response.statusText,
      code: "HTTP_ERROR",
      message: fallbackMessage,
      details: toObjectDetails(payload),
    });
  }
}
