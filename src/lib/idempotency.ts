import { createHash } from "node:crypto";
import { getRequestWorkspaceId } from "../request-context.js";

/**
 * How long a repeated tool call counts as a retry of the first one when the
 * agent passes no `idempotency_key`. Long enough to cover an agent re-sending
 * a call that timed out, short enough that posting the same text again later
 * in the day is a new post.
 */
export const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000;

/**
 * Requests sent within the window, by digest, with when each was first sent. The window counts from there:
 * fixed 10 minute clock buckets gave a retry sent seconds later a new key, and
 * so a second post, whenever the two calls fell on either side of a boundary.
 * In memory only, so after a restart the clock bucket is the fallback.
 */
type SentRequest = {
  firstAt: number;
  /** The draft or scheduled post it made. */
  postId?: string;
  /** Goes up when that post is deleted, so the same request is new again. */
  generation: number;
  /** The post a live publish answered with. Never released: that would post twice. */
  answeredWith?: string;
  /** That post is deleted; the window starts over with the next send. */
  released?: boolean;
};
const sentRequests = new Map<string, SentRequest>();

function sentRequest(request: string, now: number): SentRequest {
  const seen = sentRequests.get(request);
  if (seen?.released) {
    delete seen.released;
    seen.firstAt = now;
    return seen;
  }
  if (seen && now >= seen.firstAt && now - seen.firstAt < IDEMPOTENCY_WINDOW_MS) return seen;
  for (const [key, { firstAt }] of sentRequests) {
    if (now - firstAt >= 2 * IDEMPOTENCY_WINDOW_MS) sentRequests.delete(key);
  }
  const fresh: SentRequest = { firstAt: now, generation: 0 };
  sentRequests.set(request, fresh);
  return fresh;
}

/** Per workspace: the same call without its workspace_id is another request, and must not look like a deleted post. */
function requestDigest(tool: string, json: string): string {
  return createHash("sha256").update(`${tool}\n${getRequestWorkspaceId() ?? ""}\n${json}`).digest("hex");
}

/** The post this same request made earlier, if this process knows one. */
export function rememberedPost(tool: string, body: unknown): string | undefined {
  return sentRequests.get(requestDigest(tool, canonicalJson(body)))?.postId;
}

/** Whether this request was answered with this same post before: a stored answer, nothing new was sent. */
export function isRepeatedAnswer(tool: string, body: unknown, postId: string): boolean {
  const sent = sentRequests.get(requestDigest(tool, canonicalJson(body)));
  if (!sent) return false;
  const repeated = sent.answeredWith === postId;
  sent.answeredWith = postId;
  return repeated;
}

/** Note which post a request made, so deleting that post can release its key. */
export function rememberPost(tool: string, body: unknown, postId: string | undefined): void {
  const sent = sentRequests.get(requestDigest(tool, canonicalJson(body)));
  if (sent && postId) sent.postId = postId.toLowerCase();
}

/**
 * These posts are deleted or changed. Sending the request that made one again is not a
 * retry: with the old key the API answered with the deleted post, so the tool
 * reported a scheduled post that did not exist.
 */
export function forgetPosts(postIds: readonly string[]): void {
  const deleted = new Set(postIds.map((id) => id.toLowerCase()));
  for (const sent of sentRequests.values()) {
    if (sent.postId === undefined || !deleted.has(sent.postId)) continue;
    delete sent.postId;
    sent.released = true;
    sent.generation += 1;
  }
}

/** JSON with object keys sorted at every depth; array order is kept. */
function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * The Idempotency-Key for one create/publish tool call.
 *
 * Agents retry tool calls that time out or look failed. A fresh random key per
 * call made every retry a second post, so without an explicit key the key is
 * derived from the tool and the exact request body within
 * `IDEMPOTENCY_WINDOW_MS`: the same call again is the same key, and the API
 * replays the first response instead of posting twice. The API binds a key to
 * its body, so any change to the request is a new key and a new post.
 */
export function idempotencyKeyFor(
  tool: string,
  body: unknown,
  explicitKey?: string,
  now: number = Date.now(),
): string {
  if (explicitKey) return explicitKey;
  const json = canonicalJson(body);
  const { firstAt, generation } = sentRequest(requestDigest(tool, json), now);
  const bucket = Math.floor(firstAt / IDEMPOTENCY_WINDOW_MS);
  const window = generation > 0 ? `${bucket}.${firstAt}.${generation}` : bucket;
  const digest = createHash("sha256").update(`${tool}\n${window}\n${json}`).digest("hex");
  return `mcp-${tool}-${digest.slice(0, 40)}`;
}
