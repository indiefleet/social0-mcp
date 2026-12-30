import { config as loadDotenv } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Load local .env for stdio/npx only.
 * Hosted MCP (Cloudflare Workers) skips this — no filesystem / no file: import.meta.url.
 */
if (process.env.SOCIAL0_MCP_NO_DOTENV !== "true") {
  try {
    const metaUrl = import.meta.url;
    if (typeof metaUrl === "string" && metaUrl.startsWith("file:")) {
      loadDotenv({ path: resolve(dirname(fileURLToPath(metaUrl)), "../.env") });
    }
  } catch {
    // Workers and other non-Node runtimes: rely on process.env only.
  }
}

function parseIntAtLeast(min: number, value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function parseApiUrl(raw: string): { host: string; v1Base: string } {
  const trimmed = raw.replace(/\/$/, "");
  const host = trimmed.replace(/\/v1$/, "");
  return {
    host,
    v1Base: `${host}/v1`,
  };
}

const rawApiUrl = process.env.SOCIAL0_API_URL?.trim() || "https://api.social0.app/v1";
const { host, v1Base } = parseApiUrl(rawApiUrl);

export const config = {
  apiKey: process.env.SOCIAL0_API_KEY?.trim() ?? "",
  apiHost: host,
  v1Base,
  verbose: process.env.SOCIAL0_MCP_VERBOSE === "true",
  requestTimeoutMs: parseIntAtLeast(1, process.env.SOCIAL0_REQUEST_TIMEOUT_MS, 30_000),
  maxRetries: parseIntAtLeast(0, process.env.SOCIAL0_MAX_RETRIES, 3),
} as const;

/** Where accounts are connected: the Social0 dashboard, or the self-hosted instance in use. */
export const CONNECTIONS_URL =
  host === "https://api.social0.app" ? "https://social0.app/dashboard/connections" : `${host}/connections`;

export function isValidApiKey(key: string): boolean {
  return key.startsWith("sk_live_") || key.startsWith("s0_live_");
}

export function assertConfig(): void {
  if (!config.apiKey) {
    throw new Error(
      "SOCIAL0_API_KEY is required. Create one at https://social0.app/dashboard/api-keys",
    );
  }
  // Sent as a header: fetch refuses such a key, and its error quotes it in full.
  if (/[^\x21-\x7e]/.test(config.apiKey)) {
    throw new Error("SOCIAL0_API_KEY contains a space, a line break or another character no key has. Paste it again.");
  }
  if (!isValidApiKey(config.apiKey)) {
    throw new Error(
      'SOCIAL0_API_KEY must start with "sk_live_" (or legacy "s0_live_"). Create one at https://social0.app/dashboard/api-keys',
    );
  }
}
