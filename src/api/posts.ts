import { forgetPosts, idempotencyKeyFor, isRepeatedAnswer, rememberedPost, rememberPost } from "../lib/idempotency.js";
import type { ListPostsResponse, PostDetail, PostSummary, ScheduleResult } from "../types/index.js";
import { apiClient, Social0ApiError } from "./client.js";

export interface CreatePostPayload {
  content: string;
  platforms: string[];
  media?: string[];
  metadata?: Record<string, unknown>;
  platform_options?: Record<string, unknown>;
}

export interface UpdatePostPayload {
  content?: string;
  platforms?: string[];
  media?: string[];
  metadata?: Record<string, unknown>;
  platform_options?: Record<string, unknown>;
}

export interface ListPostsParams {
  status?: string;
  platform?: string;
  connected_account_id?: string;
  search?: string;
  limit?: number;
  page?: number;
}

export interface SchedulePostPayload {
  scheduledAt: string;
  timezone?: string;
}

function buildQuery(params: ListPostsParams): string {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.platform) query.set("platform", params.platform);
  if (params.connected_account_id) {
    query.set("connected_account_id", params.connected_account_id);
  }
  if (params.search) query.set("search", params.search);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.page !== undefined) query.set("page", String(params.page));
  const qs = query.toString();
  return qs ? `?${qs}` : "";
}

/** The API may tidy whitespace; that is not a change. */
const withoutSpace = (text: string) => text.replace(/\s+/g, "");

/**
 * Before a request is repeated: if the post it made was deleted or rewritten
 * since, in the dashboard or another app, it is a new request. The API would
 * answer it with the old one, which then read as created or scheduled. Changes
 * made through this server release the key at once (`forgetPosts`).
 */
async function releaseIfDeleted(tool: string, body: unknown, explicitKey: string | undefined): Promise<void> {
  const postId = explicitKey ? undefined : rememberedPost(tool, body);
  if (!postId) return;
  const { content } = body as { content?: string };
  await getPost(postId).then(
    (post) => {
      if (content !== undefined && post.content !== undefined && withoutSpace(post.content) !== withoutSpace(content)) forgetPosts([postId]);
    },
    (error: unknown) => {
      if (error instanceof Social0ApiError && error.status === 404) forgetPosts([postId]);
    },
  );
}

/**
 * Every create/publish call sends an Idempotency-Key: the caller's, or one
 * derived from the request (see `idempotencyKeyFor`), so a retried tool call
 * replays the first result instead of posting again.
 */
export async function createPost(
  payload: CreatePostPayload,
  idempotencyKey?: string,
): Promise<{ id: string }> {
  await releaseIfDeleted("create_draft", payload, idempotencyKey);
  const created = await apiClient.post<{ id: string }>("/posts", payload, {
    idempotencyKey: idempotencyKeyFor("create_draft", payload, idempotencyKey),
  });
  rememberPost("create_draft", payload, created.id);
  return created;
}

export async function updatePost(postId: string, payload: UpdatePostPayload): Promise<PostDetail> {
  const post = await apiClient.patch<PostDetail>(`/posts/${postId}`, payload);
  forgetPosts([postId]);
  return post;
}

export async function deletePost(postId: string): Promise<void> {
  await apiClient.delete(`/posts/${postId}`);
}

export async function listPosts(params: ListPostsParams = {}): Promise<ListPostsResponse> {
  return apiClient.get<ListPostsResponse>(`/posts${buildQuery(params)}`);
}

export async function getPost(postId: string): Promise<PostDetail> {
  return apiClient.get<PostDetail>(`/posts/${postId}`);
}

/**
 * Set when the API answered a retry with the stored 202 of the first call and
 * that call's publish job has since failed: nothing was sent again.
 */
export type ReplayedFailure = { job_status?: "failed" | "partial"; message?: string };

/**
 * What a `publish_post` call changed on the post before publishing it
 * (`handlePublishPost` PATCHes these first).
 */
export type PublishPostChanges = {
  platforms?: string[];
  media?: string[];
  platform_options?: Record<string, unknown>;
};

export async function publishPost(
  postId: string,
  idempotencyKey?: string,
  changes: PublishPostChanges = {},
): Promise<{
  tracking_id: string;
  status: string;
  stream_url: string;
  /** Set when only some accounts could be queued; the rest are marked failed. */
  warning?: string;
} & ReplayedFailure> {
  // The publish request body is empty, so the API's body check cannot tell two
  // calls apart. Without the changes in the derived key, a retry that fixed
  // the post (other media, other accounts) inside the window got the first
  // call's stored answer back, a 400 included, and published nothing.
  const started = await apiClient.post<Awaited<ReturnType<typeof publishPost>>>(`/posts/${postId}/publish`, undefined, {
    idempotencyKey: idempotencyKeyFor(
      "publish_post",
      { post_id: postId, ...changes },
      idempotencyKey,
    ),
  });
  forgetPosts([postId]);
  return started;
}

export async function schedulePost(
  postId: string,
  payload: SchedulePostPayload,
): Promise<{ post_id: string; scheduled_at: string; status: "scheduled" }> {
  const scheduled = await apiClient.post<{ post_id: string; scheduled_at: string; status: "scheduled" }>(`/posts/${postId}/schedule`, payload);
  forgetPosts([postId]);
  return scheduled;
}

export async function publishNow(
  payload: CreatePostPayload,
  idempotencyKey?: string,
): Promise<{
  post_id: string;
  tracking_id: string;
  status: string;
  stream_url: string;
  /** Set when only some accounts could be queued; the rest are marked failed. */
  warning?: string;
} & ReplayedFailure> {
  return apiClient.post("/posts/publish", payload, {
    idempotencyKey: idempotencyKeyFor("publish_now", payload, idempotencyKey),
  });
}

export async function scheduleContent(
  payload: CreatePostPayload & SchedulePostPayload,
  idempotencyKey?: string,
): Promise<ScheduleResult> {
  await releaseIfDeleted("schedule_content", payload, idempotencyKey);
  const scheduled = await apiClient.post<ScheduleResult>("/posts/schedule", payload, {
    idempotencyKey: idempotencyKeyFor("schedule_content", payload, idempotencyKey),
  });
  rememberPost("schedule_content", payload, scheduled.post_id);
  return scheduled;
}

export type { PostSummary };

export async function bulkDeletePosts(
  ids: string[],
): Promise<{ deleted: string[]; failed: { id: string; error: string }[] }> {
  return apiClient.post("/posts/bulk-delete", { ids });
}

export async function duplicatePost(
  postId: string,
  idempotencyKey?: string,
): Promise<{ id: string; /** The copy an earlier identical call made. */ repeated?: true }> {
  await releaseIfDeleted("duplicate_post", { post_id: postId }, idempotencyKey);
  const earlier = idempotencyKey ? undefined : rememberedPost("duplicate_post", { post_id: postId });
  const copy = await apiClient.post<{ id: string }>(`/posts/${postId}/duplicate`, undefined, {
    idempotencyKey: idempotencyKeyFor("duplicate_post", { post_id: postId }, idempotencyKey),
  });
  rememberPost("duplicate_post", { post_id: postId }, copy.id);
  return earlier !== undefined && earlier === copy.id.toLowerCase() ? { ...copy, repeated: true } : copy;
}

export async function postAgain(
  postId: string,
  idempotencyKey?: string,
): Promise<{ post_id: string; tracking_id: string | null; stream_url: string | null; warning?: string; repeated?: true } & ReplayedFailure> {
  const again = await apiClient.post<Awaited<ReturnType<typeof postAgain>>>(`/posts/${postId}/post-again`, undefined, {
    idempotencyKey: idempotencyKeyFor("post_again", { post_id: postId }, idempotencyKey),
  });
  // With a key of its own the caller asked for the same answer.
  const repeated = !idempotencyKey && isRepeatedAnswer("post_again", { post_id: postId }, again.post_id);
  return repeated ? { ...again, repeated: true } : again;
}

export interface AutoPlugPayload {
  metric: "likes" | "retweets";
  threshold: number;
  message: string;
  account_id?: string;
}

export async function setAutoPlug(postId: string, payload: AutoPlugPayload): Promise<Record<string, unknown>> {
  return apiClient.put(`/posts/${postId}/auto-plug`, payload);
}

export async function cancelAutoPlug(postId: string): Promise<void> {
  await apiClient.delete(`/posts/${postId}/auto-plug`);
}

export interface AutoRepostPayload {
  interval_hours?: number;
  max_reposts?: number;
  message?: string | null;
  active?: boolean;
}

export async function setAutoRepost(
  postId: string,
  payload: AutoRepostPayload,
): Promise<{ post_id: string; schedule_id: string }> {
  return apiClient.put(`/posts/${postId}/auto-repost`, payload);
}

export async function cancelAutoRepost(postId: string): Promise<void> {
  await apiClient.delete(`/posts/${postId}/auto-repost`);
}

export async function getPostEvents(postId: string): Promise<Record<string, unknown>> {
  return apiClient.get(`/posts/${postId}/events`);
}
