import { config } from "../config.js";
import {
  getRequestApiKey,
  getRequestHeaders,
  getRequestMcpClient,
  getRequestWorkspaceId,
} from "../request-context.js";
import type { ApiErrorBody } from "../types/index.js";
import { logVerbose, parseRetryAfterMs, sleep, truncate } from "../utils/index.js";

export class Social0ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly body: ApiErrorBody | undefined;
  /** Seconds the server asked us to wait (429 only, from Retry-After). */
  readonly retryAfterSec: number | undefined;

  constructor(
    message: string,
    status: number,
    body?: ApiErrorBody,
    options?: { retryAfterSec?: number | undefined },
  ) {
    super(message);
    this.name = "Social0ApiError";
    this.status = status;
    this.code = extractErrorCode(body);
    this.body = body;
    this.retryAfterSec = options?.retryAfterSec;
  }

  /**
   * Model-facing text. A 429 must read as "wait N seconds", not as a generic
   * failure, or the host retries immediately and burns the same budget again.
   */
  toToolMessage(): string {
    if (this.status === 429) {
      const wait =
        this.retryAfterSec != null
          ? `Retry after ${this.retryAfterSec} seconds.`
          : "Wait about a minute before retrying.";
      return `Rate limited by Social0 (${this.message}). ${wait} Publishing has an hourly budget shared with the dashboard, and live analytics and inbox reads a per-minute one; do not retry in a loop.`;
    }
    // Only a refused role names a permission: a lapsed plan, a missing grant or a storage error is a 403 too.
    const permission = typeof this.body?.error === "object" ? this.body.error.details?.required_permission : undefined;
    if (this.status === 403 && permission && getRequestWorkspaceId()) {
      return `${this.message} (needs ${permission}) This workspace role cannot do this action; tell the user, or check list_workspaces for the permissions they have there.`;
    }
    if (this.code === "idempotency_conflict") {
      return `${this.message} The first attempt of this exact call is still running. Wait a few seconds, then call again with the same arguments to get its result. Do not change the arguments to get past this: a changed call is a new post.`;
    }
    if (this.code === "idempotency_key_reused") {
      return `${this.message} Reuse an idempotency_key only to retry the identical call. For a different post, pass a new idempotency_key or leave it out.`;
    }
    const details = formatErrorDetails(this.body);
    return details ? `${this.message}\nDetails: ${details}` : this.message;
  }
}

/** Failures that happen before a request leaves, so it cannot have run. */
const NOT_SENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** fetch only says "fetch failed"; the reason is on `cause`. */
function networkErrorReason(error: Error): { code: string | undefined; reason: string } {
  const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  const detail = code ?? (typeof cause?.message === "string" ? cause.message : undefined);
  return { code, reason: detail ? `${error.message}: ${detail}` : error.message };
}

/**
 * What the model may do after a write whose answer never came. Without it a
 * timed out publish or reply read as a plain failure, and was sent again.
 */
function unknownOutcomeNote(method: HttpMethod, idempotencyKey: string | undefined): string {
  if (method === "GET") return "";
  return idempotencyKey
    ? ` It may have gone through. To find out, call again with the same arguments and idempotency_key=${JSON.stringify(idempotencyKey)}: for 24 hours that returns the first result and does not post twice.`
    : " It may have gone through. Check before you send it again.";
}

/** Longest `Details:` text handed to the model; the rest is cut. */
const MAX_DETAILS_CHARS = 1500;

/**
 * The typed error's `details` (e.g. the field-level `issues` behind a 400
 * "Invalid request body."), as compact JSON. Without it the model only sees
 * the generic message and cannot tell which argument to fix.
 */
export function formatErrorDetails(body: ApiErrorBody | undefined): string | undefined {
  if (!body || typeof body.error !== "object" || body.error === null) return undefined;
  const { details, issues } = body.error;
  const payload =
    details && Object.keys(details).length > 0 ? details : issues !== undefined ? { issues } : undefined;
  if (payload === undefined) return undefined;
  let text: string;
  try {
    text = JSON.stringify(payload);
  } catch {
    return undefined;
  }
  if (!text || text === "{}") return undefined;
  return truncate(text, MAX_DETAILS_CHARS);
}

/** Whole seconds to wait per a Retry-After header, or undefined when absent. */
export function retryAfterSeconds(header: string | null): number | undefined {
  const ms = parseRetryAfterMs(header);
  if (ms == null || !Number.isFinite(ms)) return undefined;
  return Math.max(1, Math.ceil(ms / 1000));
}

/**
 * Longest Retry-After the client waits out by itself. The publish budget is
 * hourly, so its Retry-After can be most of an hour: sleeping on that held
 * the tool call open past every host's timeout, then sent the request anyway
 * long after the model had given up (and possibly retried under a new
 * derived idempotency key, which posts twice). Longer waits go back to the
 * model as "retry after N seconds".
 */
export const MAX_AUTO_RETRY_WAIT_MS = 10_000;

/**
 * How long to wait before retrying a 429 in-process, or null to stop and
 * report it. No header: exponential backoff (1s, 2s, 4s, capped at 8s).
 */
export function rateLimitBackoffMs(retryAfterHeader: string | null, attempt: number): number | null {
  const retryAfter = parseRetryAfterMs(retryAfterHeader);
  if (retryAfter == null || !Number.isFinite(retryAfter)) {
    return Math.min(1000 * 2 ** attempt, 8000);
  }
  if (retryAfter > MAX_AUTO_RETRY_WAIT_MS) return null;
  return Math.max(0, retryAfter);
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  idempotencyKey?: string;
}

/** Account-level `/v1` paths: the server refuses `workspace_id` on these. */
const ACCOUNT_LEVEL_PATH = /^\/(me|workspaces|webhooks)(\/|\?|$)/;

/** Appends the tool call's `workspace_id` to every workspace-scoped path. */
export function withWorkspaceId(
  path: string,
  workspaceId: string | undefined = getRequestWorkspaceId(),
): string {
  if (!workspaceId || ACCOUNT_LEVEL_PATH.test(path)) return path;
  return `${path}${path.includes("?") ? "&" : "?"}workspace_id=${encodeURIComponent(workspaceId)}`;
}

function buildUrl(base: string, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${base.replace(/\/$/, "")}${normalizedPath}`;
}

async function parseJsonSafe(response: Response): Promise<ApiErrorBody | undefined> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as ApiErrorBody;
  } catch {
    // A gateway's HTML error page says nothing useful; report the status.
    if (/^\s*</.test(text)) return undefined;
    return { error: text };
  }
}

function extractErrorCode(body: ApiErrorBody | undefined): string | undefined {
  if (!body) return undefined;
  if (typeof body.error === "object" && body.error?.code) return body.error.code;
  return body.code;
}

function errorMessage(body: ApiErrorBody | undefined, status: number): string {
  if (!body) return `HTTP ${status}`;
  if (typeof body.error === "object" && body.error?.message) return body.error.message;
  if (typeof body.error === "string") return body.error;
  if (body.message) return body.message;
  return `HTTP ${status}`;
}

/**
 * `Code: Message` from an S3/R2 XML error body (e.g. SignatureDoesNotMatch,
 * EntityTooLarge), so a failed storage PUT says why rather than only the
 * status. Nothing else from the body is passed on.
 */
export function storageErrorReason(body: string): string | undefined {
  const code = /<Code>([^<]{1,100})<\/Code>/.exec(body)?.[1]?.trim();
  const message = /<Message>([^<]{1,300})<\/Message>/.exec(body)?.[1]?.trim();
  if (code && message) return `${code}: ${message}`;
  return code || message || undefined;
}

export class Social0ApiClient {
  /** Optional explicit key. When omitted, resolve per request via ALS / env. */
  private readonly apiKeyOverride: string | undefined;

  constructor(apiKey?: string) {
    this.apiKeyOverride = apiKey;
  }

  /**
   * Must resolve at call time — the module-level `apiClient` singleton is
   * constructed at import (before hosted MCP sets AsyncLocalStorage).
   */
  private resolveApiKey(): string {
    return this.apiKeyOverride ?? getRequestApiKey();
  }

  async get<T>(path: string, options?: Omit<RequestOptions, "method" | "body">): Promise<T> {
    return this.request<T>(path, { ...options, method: "GET" });
  }

  async post<T>(path: string, body?: unknown, options?: Omit<RequestOptions, "method">): Promise<T> {
    return this.request<T>(path, { ...options, method: "POST", body });
  }

  async put<T>(path: string, body?: unknown, options?: Omit<RequestOptions, "method">): Promise<T> {
    return this.request<T>(path, { ...options, method: "PUT", body });
  }

  async patch<T>(path: string, body?: unknown, options?: Omit<RequestOptions, "method">): Promise<T> {
    return this.request<T>(path, { ...options, method: "PATCH", body });
  }

  async delete<T>(path: string, options?: Omit<RequestOptions, "method" | "body">): Promise<T> {
    return this.request<T>(path, { ...options, method: "DELETE" });
  }

  async putRaw(url: string, body: Buffer, contentType: string, timeoutMs?: number): Promise<void> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? config.requestTimeoutMs);

    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body,
        signal: controller.signal,
      });

      logVerbose(`PUT ${url.split("?")[0]}`, { status: response.status, latencyMs: Date.now() - started });

      if (!response.ok) {
        const reason = storageErrorReason(await response.text().catch(() => ""));
        throw new Social0ApiError(
          `Media upload failed with HTTP ${response.status}${reason ? ` (${reason})` : ""}`,
          response.status,
        );
      }
    } catch (error) {
      if (error instanceof Social0ApiError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new Social0ApiError("Media upload timed out", 408);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? "GET";
    const url = buildUrl(config.v1Base, withWorkspaceId(path.startsWith("/") ? path : `/${path}`));
    const apiKey = this.resolveApiKey();
    let attempt = 0;

    while (true) {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? config.requestTimeoutMs,
      );

      try {
        const headers: Record<string, string> = {
          ...getRequestHeaders(),
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          // Lets Social0 label posts this client creates ("MCP" source chip).
          "X-Social0-Client": "mcp",
          ...options.headers,
        };
        // Hosted MCP: which host app (ChatGPT, Claude…) made this call.
        const mcpClient = getRequestMcpClient();
        if (mcpClient) headers["X-Social0-Mcp-Client"] = mcpClient;

        if (options.idempotencyKey) {
          headers["Idempotency-Key"] = options.idempotencyKey;
        }

        const init: RequestInit = {
          method,
          headers,
          signal: controller.signal,
        };

        if (options.body !== undefined) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(options.body);
        }

        const response = await fetch(url, init);
        const latencyMs = Date.now() - started;

        logVerbose(`${method} ${url}`, {
          status: response.status,
          latencyMs,
          attempt: attempt + 1,
        });

        if (response.status === 429 && attempt < config.maxRetries) {
          const backoff = rateLimitBackoffMs(response.headers.get("retry-after"), attempt);
          if (backoff !== null) {
            attempt += 1;
            await sleep(backoff);
            continue;
          }
        }

        if (!response.ok) {
          const body = await parseJsonSafe(response);
          // A failing server or gateway may have done it first. A 503 in JSON says nothing went out.
          const unsure = response.status >= 500 && response.status !== 501 && !(response.status === 503 && typeof body?.error === "object");
          const message = errorMessage(body, response.status);
          throw new Social0ApiError(
            unsure ? `${message.replace(/\.$/, "")}.${unknownOutcomeNote(method, options.idempotencyKey)}` : message,
            response.status,
            body,
            response.status === 429
              ? { retryAfterSec: retryAfterSeconds(response.headers.get("retry-after")) }
              : undefined,
          );
        }

        if (response.status === 204) {
          return undefined as T;
        }

        const text = await response.text();
        if (!text) {
          return undefined as T;
        }

        return JSON.parse(text) as T;
      } catch (error) {
        if (error instanceof Social0ApiError) throw error;
        const outcome = unknownOutcomeNote(method, options.idempotencyKey);
        if (error instanceof Error && error.name === "AbortError") {
          throw new Social0ApiError(`Request timed out: ${method} ${path}.${outcome}`, 408);
        }
        if (error instanceof SyntaxError) {
          throw new Social0ApiError(`Social0 sent an answer that is not JSON: ${method} ${path}.${outcome}`, 502);
        }
        if (error instanceof TypeError) {
          const { code, reason } = networkErrorReason(error);
          throw new Error(
            code && NOT_SENT_CODES.has(code)
              ? `Could not reach Social0 (${reason}). Nothing was sent.`
              : `Connection to Social0 lost (${reason}): ${method} ${path}.${outcome}`,
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

export function getApiClient(): Social0ApiClient {
  return new Social0ApiClient();
}

/** @deprecated Prefer getApiClient() for request-scoped credentials. */
export const apiClient = getApiClient();
