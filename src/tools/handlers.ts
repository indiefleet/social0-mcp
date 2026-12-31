import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { forgetPosts } from "../lib/idempotency.js";
import { scheduleTime } from "../lib/schedule-time.js";
import { Social0ApiError } from "../api/client.js";
import { accountsApi, mediaApi, postsApi, publishApi, webhooksApi } from "../api/index.js";
import { formatPlatformSuggestions, suggestPlatforms, inferPostFormForSuggestion } from "../api/platform-suggestions.js";
import type {
  ConnectAccountInput,
  CreateWebhookInput,
  DeletePostsInput,
  DisconnectAccountInput,
  ListWebhookDeliveriesInput,
  PostActionInput,
  PostIdInput,
  SetAutoPlugInput,
  SetAutoRepostInput,
  UpdateWebhookInput,
  WebhookIdInput,
  CreatePostInput,
  DeletePostInput,
  GetPostInput,
  GetPublishStatusInput,
  ListPostsInput,
  PublishNowInput,
  PublishPostInput,
  ScheduleContentInput,
  SchedulePostInput,
  SuggestBestPlatformsInput,
  UpdatePostInput,
  UploadMediaInput,
} from "../schemas/tools.js";
import type { Platform, PostDetail } from "../types/index.js";
import { formatAccountsList, formatPostSummary, resolveAccountIds } from "../utils/accounts.js";
import { getRequestWorkspaceId } from "../request-context.js";
import { formatToolError, isUuid, resolveUploadMediaInput } from "../utils/index.js";
import { resolvePostFormFromMediaIds, validatePlatformsForForm } from "../utils/post-form.js";

function textResult(text: string, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text }],
    isError,
  };
}

function jsonResult(data: unknown): CallToolResult {
  return textResult(JSON.stringify(data, null, 2));
}

function handleApiError(context: string, error: unknown, changed?: string): CallToolResult {
  const message = error instanceof Social0ApiError ? error.toToolMessage() : error instanceof Error ? error.message : String(error);
  const note = changed ? ` Before this failed, ${changed}. That edit stays.` : "";
  return textResult(formatToolError(context, `${message}${note}`), true);
}

/**
 * Connected accounts, only when a target is named by platform and needs
 * looking up. When every target is already an account UUID there is nothing
 * to resolve: the API validates ownership and the post form itself, so the
 * extra GET /v1/accounts (and its rate-limit cost) is skipped.
 */
async function accountsForTargets(
  platforms: string[],
): Promise<Awaited<ReturnType<typeof accountsApi.listAccounts>> | null> {
  if (platforms.length > 0 && platforms.every((p) => isUuid(p))) return null;
  return accountsApi.listAccounts();
}

async function resolveAccountsForPost(
  context: string,
  platforms: string[],
  accounts: Awaited<ReturnType<typeof accountsApi.listAccounts>> | null,
  media?: string[],
): Promise<{ accountIds: string[]; error?: CallToolResult }> {
  if (accounts === null) {
    return { accountIds: [...new Set(platforms.map((p) => p.toLowerCase()))] };
  }
  const { accountIds, errors } = resolveAccountIds(platforms, accounts);
  if (errors.length > 0) {
    return { accountIds: [], error: textResult(formatToolError(context, errors.join("; ")), true) };
  }
  if (accountIds.length === 0) {
    return { accountIds: [], error: textResult(formatToolError(context, "No valid target accounts"), true) };
  }

  const { form, mediaErrors } = await resolvePostFormFromMediaIds(media);
  if (mediaErrors.length > 0) {
    return { accountIds: [], error: textResult(formatToolError(context, mediaErrors.join("; ")), true) };
  }
  const formErrors = validatePlatformsForForm(form, accountIds, accounts, media);
  if (formErrors.length > 0) {
    return { accountIds: [], error: textResult(formatToolError(context, formErrors.join("; ")), true) };
  }

  return { accountIds };
}

/** `error` ends the call; `changed` says what the edit before the publish or schedule did to the post. */
type TargetsUpdate = { error?: CallToolResult; changed?: string };

async function updateExistingPostTargets(input: {
  context: "publish post" | "schedule post";
  postId: string;
  platforms?: string[];
  media?: string[];
  platform_options?: Record<string, unknown>;
}): Promise<TargetsUpdate> {
  const refuse = (reason: string): TargetsUpdate => ({ error: textResult(formatToolError(input.context, reason), true) });
  if (
    input.platforms === undefined &&
    input.media === undefined &&
    input.platform_options === undefined
  ) {
    return {};
  }

  const [post, accounts] = await Promise.all([
    postsApi.getPost(input.postId),
    accountsApi.listAccounts(),
  ]);

  // Already sent, so this repeats a call that timed out: its edit went in the
  // first time. Go on to the publish request, whose Idempotency-Key gets the
  // first call's answer, instead of reporting a publish that worked as failed.
  if (post.status === "publishing" || post.status === "published") return {};
  if (post.status === "failed" || post.status === "partial") {
    return refuse(
      `This post was already published with status "${post.status}", so its accounts, media and options can no longer change. To send it again to the accounts that failed, call publish_post with only post_id (and a new idempotency_key). To publish a changed version, use duplicate_post and edit the copy.`,
    );
  }

  let accountIds: string[];
  if (input.platforms !== undefined) {
    const resolved = resolveAccountIds(input.platforms, accounts);
    if (resolved.errors.length > 0) {
      return refuse(resolved.errors.join("; "));
    }
    accountIds = resolved.accountIds;
  } else {
    accountIds = [
      ...new Set(post.platforms.map((p) => p.connected_account_id).filter(Boolean)),
    ];
  }

  if (accountIds.length === 0) {
    return refuse("No valid target accounts");
  }

  const names = new Map(accounts.map((a) => [a.id, `${a.platform}${a.username ? ` @${a.username}` : ""}`]));
  const dropped = [...new Set(post.platforms.map((p) => p.connected_account_id))]
    .filter((id) => id && !accountIds.includes(id))
    .map((id) => names.get(id) ?? id);
  // "Put it on X now" used to take the post off the other accounts it was scheduled for, without a word.
  if (input.context === "publish post" && post.status === "scheduled" && dropped.length > 0) {
    return refuse(
      `This post is also scheduled for ${dropped.join(", ")}, and publishing it only to the accounts you named would cancel that. Nothing was changed. To publish everywhere now, leave out platforms. To publish to the named accounts now and keep the rest scheduled: duplicate_post, then publish_post on the copy with platforms set to the named accounts, then update_draft on this post with platforms set to the accounts that stay scheduled.`,
    );
  }

  const media = input.media ?? post.media_ids;
  const { form, mediaErrors } = await resolvePostFormFromMediaIds(media);
  if (mediaErrors.length > 0) {
    return refuse(mediaErrors.join("; "));
  }
  const formErrors = validatePlatformsForForm(form, accountIds, accounts, media);
  if (formErrors.length > 0) {
    return refuse(formErrors.join("; "));
  }

  const payload: Parameters<typeof postsApi.updatePost>[1] = {};
  if (input.platforms !== undefined) payload.platforms = accountIds;
  if (input.media !== undefined) payload.media = input.media;
  if (input.platform_options !== undefined) payload.platform_options = input.platform_options;

  if (Object.keys(payload).length > 0) {
    await postsApi.updatePost(input.postId, payload);
    const what = Object.keys(payload).map((key) => (key === "platforms" ? "accounts" : key.replace("_", " "))).join(", ");
    return { changed: `the post's ${what} were changed${dropped.length > 0 ? `, and it no longer goes to ${dropped.join(", ")}` : ""}` };
  }

  return {};
}

/**
 * The model-facing note for a publish the API accepted. When only part of the
 * fan-out could be queued the API sets `warning` and marks the other accounts
 * failed on the post. That is not a plain success: the model has to tell the
 * user, and must follow the job rather than publish again, which would post a
 * second time to the accounts that were queued.
 */
function publishStartedMessage(
  started: string,
  result: { tracking_id: string; warning?: string } & postsApi.ReplayedFailure,
): { success: boolean; message: string; warning?: string; job_status?: string } {
  // The job is only visible in the workspace it was started in.
  const workspaceId = getRequestWorkspaceId();
  const follow = `Use get_publish_status with tracking_id=${result.tracking_id}${workspaceId ? ` and workspace_id=${workspaceId}` : ""} to monitor.`;
  if (result.job_status) {
    return {
      success: false,
      job_status: result.job_status,
      message: `${result.message ?? "This repeats an earlier call whose publish job has since failed. Nothing was sent again."} In this server, publish_post with this post_id and a new idempotency_key sends the post again to the accounts that failed only.`,
    };
  }
  if (!result.warning) return { success: true, message: `${started} ${follow}` };
  return {
    success: true,
    warning: result.warning,
    message: `Only part of this post was queued: ${result.warning} The accounts that were not queued are marked failed on the post. Tell the user which ones. Do not publish again to retry them: that would post a second time to the accounts that were queued. ${follow}`,
  };
}

export async function handleListAccounts(): Promise<CallToolResult> {
  try {
    const accounts = await accountsApi.listAccounts();
    return textResult(`Connected accounts (${accounts.length}):\n\n${formatAccountsList(accounts)}`);
  } catch (error) {
    return handleApiError("list accounts", error);
  }
}

export async function handleCreatePost(input: CreatePostInput): Promise<CallToolResult> {
  try {
    const accounts = await accountsForTargets(input.platforms);
    const { accountIds, error } = await resolveAccountsForPost(
      "create draft",
      input.platforms,
      accounts,
      input.media,
    );
    if (error) return error;

    const created = await postsApi.createPost(
      {
        content: input.content,
        platforms: accountIds,
        ...(input.media ? { media: input.media } : {}),
        ...(input.platform_options ? { platform_options: input.platform_options } : {}),
      },
      input.idempotency_key,
    );

    // The draft exists either way: a failed read is not a failed create.
    // Except when it is gone: the API answered a repeat of an earlier call with a draft deleted since.
    const post = await postsApi.getPost(created.id).catch((error: unknown) => {
      if (error instanceof Social0ApiError && error.status === 404) return null;
      return { id: created.id };
    });
    if (!post) {
      return textResult(
        formatToolError("create draft", `This repeats an earlier call whose draft (${created.id}) was deleted since. Nothing was created. To make it again, pass a new idempotency_key.`),
        true,
      );
    }

    return jsonResult({
      success: true,
      post,
      message: `Draft created (${created.id}). Use publish_post or schedule_post when ready.`,
    });
  } catch (error) {
    return handleApiError("create draft", error);
  }
}

/**
 * An account can have its own text or media on a post (platform_options, or the dashboard's
 * per-network editor). It publishes that, whatever the post's own text now says.
 */
function ownVersionsWarning(post: PostDetail, sent: { content?: string | undefined; media?: string[] | undefined }): string | undefined {
  const captions = (post.metadata?.accountCaptions ?? {}) as Record<string, unknown>;
  const media = (post.metadata?.accountMedia ?? {}) as Record<string, unknown>;
  const targets = (post.platforms ?? []).filter((p) => p.connected_account_id);
  const own = [
    ...(sent.content === undefined
      ? []
      : targets
          .filter((p) => typeof captions[p.connected_account_id] === "string" && String(captions[p.connected_account_id]).trim() !== sent.content!.trim())
          .map((p) => `${p.platform} publishes its own text: ${JSON.stringify(captions[p.connected_account_id])}`)),
    ...(sent.media === undefined
      ? []
      : targets
          .filter((p) => Array.isArray(media[p.connected_account_id]) && JSON.stringify(media[p.connected_account_id]) !== JSON.stringify(sent.media))
          .map((p) => `${p.platform} publishes its own media`)),
  ];
  return own.length > 0
    ? `Not every account gets this change. ${own.join(". ")}. To change that too, call update_draft with platform_options.<platform>.content or .media.`
    : undefined;
}

export async function handleUpdatePost(input: UpdatePostInput): Promise<CallToolResult> {
  try {
    const payload: Parameters<typeof postsApi.updatePost>[1] = {};

    if (input.content !== undefined) payload.content = input.content;
    if (input.media !== undefined) payload.media = input.media;
    if (input.platform_options !== undefined) payload.platform_options = input.platform_options;

    if (input.platforms) {
      const accounts = await accountsApi.listAccounts();
      const { accountIds, errors } = resolveAccountIds(input.platforms, accounts);
      if (errors.length > 0) {
        return textResult(formatToolError("update draft", errors.join("; ")), true);
      }
      const media = input.media ?? (await postsApi.getPost(input.post_id)).media_ids;
      const { form, mediaErrors } = await resolvePostFormFromMediaIds(media);
      if (mediaErrors.length > 0) {
        return textResult(formatToolError("update draft", mediaErrors.join("; ")), true);
      }
      const formErrors = validatePlatformsForForm(form, accountIds, accounts, media);
      if (formErrors.length > 0) {
        return textResult(formatToolError("update draft", formErrors.join("; ")), true);
      }
      payload.platforms = accountIds;
    }

    const post = await postsApi.updatePost(input.post_id, payload);
    const warning = ownVersionsWarning(post, input);
    return jsonResult({ success: true, post, ...(warning ? { warning } : {}) });
  } catch (error) {
    return handleApiError("update draft", error);
  }
}

export async function handleDeletePost(input: DeletePostInput): Promise<CallToolResult> {
  try {
    await postsApi.deletePost(input.post_id);
    forgetPosts([input.post_id]);
    return jsonResult({
      success: true,
      message: `Unpublished draft/schedule ${input.post_id} deleted from Social0. Published network posts are unaffected and cannot be deleted via this tool.`,
    });
  } catch (error) {
    return handleApiError("delete draft", error);
  }
}

export async function handleListPosts(input: ListPostsInput): Promise<CallToolResult> {
  try {
    const listParams: Parameters<typeof postsApi.listPosts>[0] = { limit: input.limit };
    if (input.page !== undefined) listParams.page = input.page;
    if (input.status !== undefined) listParams.status = input.status;
    if (input.platform !== undefined) listParams.platform = input.platform;
    if (input.search !== undefined) listParams.search = input.search;
    if (input.connected_account_id !== undefined) {
      listParams.connected_account_id = input.connected_account_id;
    } else if (input.account !== undefined) {
      const accounts = await accountsApi.listAccounts();
      const { accountIds, errors } = resolveAccountIds([input.account], accounts);
      if (errors.length > 0) {
        return textResult(formatToolError("list posts", errors.join("; ")), true);
      }
      const accountId = accountIds[0];
      if (!accountId) {
        return textResult(formatToolError("list posts", "No valid target account"), true);
      }
      listParams.connected_account_id = accountId;
    }

    const response = await postsApi.listPosts(listParams);

    const { page, total, total_pages: totalPages } = response.pagination;
    if (response.data.length === 0) {
      return textResult(
        total > 0
          ? `No posts on page ${page}; there are ${total} matching posts on ${totalPages} page(s).`
          : "No posts found matching your filters.",
      );
    }

    const lines = response.data.map((p) =>
      formatPostSummary({
        id: p.id,
        content: p.content,
        status: p.status,
        scheduled_at: p.scheduled_at,
      }),
    );

    const more =
      page < totalPages ? `\n\nMore posts: call list_posts again with page=${page + 1}.` : "";
    return textResult(
      `Posts (${response.data.length} of ${total}, page ${page} of ${totalPages}):\n\n${lines.join("\n")}${more}`,
    );
  } catch (error) {
    return handleApiError("list posts", error);
  }
}

export async function handleGetPost(input: GetPostInput): Promise<CallToolResult> {
  try {
    const post = await postsApi.getPost(input.post_id);
    return jsonResult(post);
  } catch (error) {
    return handleApiError("get post", error);
  }
}

export async function handlePublishPost(input: PublishPostInput): Promise<CallToolResult> {
  let changed: string | undefined;
  try {
    const update = await updateExistingPostTargets({
      context: "publish post",
      postId: input.post_id,
      ...(input.platforms !== undefined ? { platforms: input.platforms } : {}),
      ...(input.media !== undefined ? { media: input.media } : {}),
      ...(input.platform_options !== undefined ? { platform_options: input.platform_options } : {}),
    });
    if (update.error) return update.error;
    changed = update.changed;

    const result = await postsApi.publishPost(input.post_id, input.idempotency_key, {
      ...(input.platforms !== undefined ? { platforms: input.platforms } : {}),
      ...(input.media !== undefined ? { media: input.media } : {}),
      ...(input.platform_options !== undefined ? { platform_options: input.platform_options } : {}),
    });

    // The API answers a repeated call with its first answer. If the post was scheduled in between,
    // it goes out then, not now. A failed read says nothing about it.
    const now = result.job_status ? undefined : await postsApi.getPost(input.post_id).catch(() => undefined);
    if (now?.status === "scheduled") {
      return textResult(
        formatToolError(
          "publish post",
          `This repeats an earlier call, and the post was scheduled${now.scheduled_at ? ` for ${now.scheduled_at}` : ""} since. Nothing was published now. To publish it now, pass a new idempotency_key.`,
        ),
        true,
      );
    }

    return jsonResult({
      tracking_id: result.tracking_id,
      status: result.status,
      stream_url: result.stream_url,
      ...publishStartedMessage("Publishing started.", result),
      ...(changed ? { changed } : {}),
    });
  } catch (error) {
    return handleApiError("publish post", error, changed);
  }
}

export async function handleSchedulePost(input: SchedulePostInput): Promise<CallToolResult> {
  let changed: string | undefined;
  try {
    const update = await updateExistingPostTargets({
      context: "schedule post",
      postId: input.post_id,
      ...(input.platforms !== undefined ? { platforms: input.platforms } : {}),
      ...(input.media !== undefined ? { media: input.media } : {}),
      ...(input.platform_options !== undefined ? { platform_options: input.platform_options } : {}),
    });
    if (update.error) return update.error;
    changed = update.changed;

    const { timezone, warning } = scheduleTime(input.scheduled_at, input.timezone);
    const result = await postsApi.schedulePost(input.post_id, {
      scheduledAt: input.scheduled_at,
      ...(timezone ? { timezone } : {}),
    });

    return jsonResult({
      success: true,
      ...result,
      message: `Post scheduled for ${result.scheduled_at} (UTC).`,
      ...(changed ? { changed } : {}),
      ...(warning ? { warning } : {}),
    });
  } catch (error) {
    return handleApiError("schedule post", error, changed);
  }
}

export async function handleUploadMedia(input: UploadMediaInput): Promise<CallToolResult> {
  try {
    const file = await resolveUploadMediaInput({
      ...(input.file_path !== undefined ? { file_path: input.file_path } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
      ...(input.filename !== undefined ? { filename: input.filename } : {}),
      ...(input.mime_type !== undefined ? { mime_type: input.mime_type } : {}),
    });
    const media = await mediaApi.uploadMediaBuffer({
      buffer: file.buffer,
      filename: file.filename,
      mimeType: file.mimeType,
    });

    return jsonResult({
      success: true,
      mediaId: media.id,
      url: media.url,
      source: file.source,
      message: `Uploaded ${file.filename} via ${file.source}. Use mediaId in create_draft, publish_post, schedule_post, publish_now, or schedule_content.`,
    });
  } catch (error) {
    return handleApiError("upload media", error);
  }
}

export async function handlePublishNow(input: PublishNowInput): Promise<CallToolResult> {
  try {
    const accounts = await accountsForTargets(input.platforms);
    const { accountIds, error } = await resolveAccountsForPost(
      "publish now",
      input.platforms,
      accounts,
      input.media,
    );
    if (error) return error;

    const result = await postsApi.publishNow(
      {
        content: input.content,
        platforms: accountIds,
        ...(input.media ? { media: input.media } : {}),
        ...(input.platform_options ? { platform_options: input.platform_options } : {}),
      },
      input.idempotency_key,
    );

    return jsonResult({
      post_id: result.post_id,
      tracking_id: result.tracking_id,
      status: result.status,
      stream_url: result.stream_url,
      ...publishStartedMessage("Post created and publishing started.", result),
    });
  } catch (error) {
    return handleApiError("publish now", error);
  }
}

/**
 * The API answers a repeated call with what it answered first, for 24 hours. If that post was
 * deleted, moved or turned into a draft since, "scheduled" would not be true.
 */
async function replayedPostProblem(result: { post_id: string; scheduled_at: string }): Promise<string | undefined> {
  let now: string | undefined;
  try {
    const post = await postsApi.getPost(result.post_id);
    if (post.status === "draft") now = "is a draft now";
    else if (post.status === "scheduled" && post.scheduled_at && Date.parse(post.scheduled_at) !== Date.parse(result.scheduled_at)) {
      now = `is scheduled for ${post.scheduled_at} now`;
    }
  } catch (error) {
    // Any other failed read says nothing about the post: it is scheduled.
    if (error instanceof Social0ApiError && error.status === 404) now = "was deleted since";
  }
  return now
    ? `This repeats an earlier call, and the post made then (${result.post_id}) ${now}. Nothing new was scheduled. To schedule this as a new post, pass a new idempotency_key.`
    : undefined;
}

export async function handleScheduleContent(input: ScheduleContentInput): Promise<CallToolResult> {
  try {
    const accounts = await accountsForTargets(input.platforms);
    const { accountIds, error } = await resolveAccountsForPost(
      "schedule content",
      input.platforms,
      accounts,
      input.media,
    );
    if (error) return error;

    const { timezone, warning } = scheduleTime(input.scheduled_at, input.timezone);
    const result = await postsApi.scheduleContent(
      {
        content: input.content,
        platforms: accountIds,
        scheduledAt: input.scheduled_at,
        ...(timezone ? { timezone } : {}),
        ...(input.media ? { media: input.media } : {}),
        ...(input.platform_options ? { platform_options: input.platform_options } : {}),
      },
      input.idempotency_key,
    );

    const problem = await replayedPostProblem(result);
    if (problem) return textResult(formatToolError("schedule content", problem), true);

    return jsonResult({
      success: true,
      post_id: result.post_id,
      scheduled_at: result.scheduled_at,
      status: result.status,
      message: `Content created and scheduled for ${result.scheduled_at} (UTC).`,
      ...(warning ? { warning } : {}),
    });
  } catch (error) {
    return handleApiError("schedule content", error);
  }
}

export async function handleGetPublishStatus(input: GetPublishStatusInput): Promise<CallToolResult> {
  try {
    const snapshot = await publishApi.getPublishStatus(input.tracking_id);

    return jsonResult({
      tracking_id: snapshot.tracking_id,
      post_id: snapshot.post_id,
      overall_status: snapshot.status,
      progress: {
        total: snapshot.total,
        completed: snapshot.completed,
        failed: snapshot.failed,
      },
      platform_statuses: snapshot.platform_statuses,
      errors: snapshot.errors,
      failure_reason: snapshot.failure_reason,
      created_at: snapshot.created_at,
      completed_at: snapshot.completed_at,
    });
  } catch (error) {
    return handleApiError("get publish status", error);
  }
}

export async function handleSuggestBestPlatforms(
  input: SuggestBestPlatformsInput,
): Promise<CallToolResult> {
  try {
    let connectedPlatforms: Platform[] | undefined;
    let inactivePlatforms: Platform[] | undefined;
    try {
      const accounts = await accountsApi.listAccounts();
      connectedPlatforms = accounts
        .filter((a) => a.is_active)
        .map((a) => a.platform as Platform);
      inactivePlatforms = accounts.filter((a) => !a.is_active).map((a) => a.platform as Platform);
    } catch {
      // Fall back to offline heuristics if accounts cannot be fetched.
    }

    const hasMedia =
      input.has_media ||
      input.media_is_video === true ||
      input.media_type === "image" ||
      input.media_type === "video";
    const form = inferPostFormForSuggestion({
      hasMedia,
      ...(input.media_is_video !== undefined ? { mediaIsVideo: input.media_is_video } : {}),
      ...(input.media_type !== undefined ? { mediaType: input.media_type } : {}),
    });

    const suggestions = suggestPlatforms({
      content: input.content,
      hasMedia: input.has_media || input.media_is_video === true,
      ...(input.media_is_video !== undefined ? { mediaIsVideo: input.media_is_video } : {}),
      ...(input.media_type ? { mediaType: input.media_type } : {}),
      ...(connectedPlatforms ? { connectedPlatforms } : {}),
      ...(inactivePlatforms ? { inactivePlatforms } : {}),
    });

    const recommended = suggestions.filter((s) => s.recommended).map((s) => s.platform);

    return textResult(
      `Platform recommendations:\n\n${formatPlatformSuggestions(suggestions, form)}\n\nRecommended: ${recommended.join(", ") || "none"}`,
    );
  } catch (error) {
    return handleApiError("suggest platforms", error);
  }
}

/** One API call, its JSON (plus an optional note for the model) as the result. */
async function jsonCall(
  context: string,
  call: () => Promise<unknown>,
  message?: string | ((data: any) => string),
): Promise<CallToolResult> {
  try {
    const data = (await call()) ?? { success: true };
    if (!message) return jsonResult(data);
    const note = typeof message === "string" ? message : message(data);
    return jsonResult(typeof data === "object" && !Array.isArray(data) ? { ...data, message: note } : { data, message: note });
  } catch (error) {
    return handleApiError(context, error);
  }
}

export const handleWhoami = () => jsonCall("whoami", () => accountsApi.getMe());

export const handleListWorkspaces = () =>
  jsonCall(
    "list workspaces",
    async () => ({ data: await accountsApi.listWorkspaces() }),
    "Pass a workspace's id as workspace_id to act inside it. Without workspace_id, tools act on the user's personal accounts.",
  );

export const handleConnectAccount = (input: ConnectAccountInput) =>
  jsonCall(
    "connect account",
    () => accountsApi.connectAccount(input.platform),
    "Give authorization_url to the user to open in their browser and approve. Then call list_accounts to confirm.",
  );

export const handleDisconnectAccount = (input: DisconnectAccountInput) =>
  jsonCall(
    "disconnect account",
    () => accountsApi.disconnectAccount(input.account_id),
    `Account ${input.account_id} disconnected.`,
  );

export const handleDeletePosts = (input: DeletePostsInput) =>
  jsonCall("delete posts", async () => {
    const result = await postsApi.bulkDeletePosts(input.ids);
    if (Array.isArray(result.deleted)) forgetPosts(result.deleted);
    return result;
  });

export const handleDuplicatePost = (input: PostActionInput) =>
  jsonCall(
    "duplicate post",
    () => postsApi.duplicatePost(input.post_id, input.idempotency_key),
    (d: Awaited<ReturnType<typeof postsApi.duplicatePost>>) =>
      d.repeated
        ? `This repeats an earlier call: ${d.id} is the copy made then, and nothing new was created. For another copy, pass a new idempotency_key.`
        : `Draft copy created (${d.id}). Edit it with update_draft, then publish_post or schedule_post.`,
  );

export const handlePostAgain = (input: PostActionInput) =>
  jsonCall(
    "post again",
    () => postsApi.postAgain(input.post_id, input.idempotency_key),
    (d: Awaited<ReturnType<typeof postsApi.postAgain>>) =>
      d.repeated && !d.job_status
        ? `This repeats an earlier call: ${d.post_id} is the post made then, and nothing new was sent. To publish it once more, pass a new idempotency_key.`
        : d.tracking_id
        ? publishStartedMessage("Published as a new post.", { ...d, tracking_id: d.tracking_id }).message
        : "New post created.",
  );

export const handleSetAutoPlug = ({ post_id, ...body }: SetAutoPlugInput) =>
  jsonCall("set auto-plug", () =>
    postsApi.setAutoPlug(post_id, {
      metric: body.metric,
      threshold: body.threshold,
      message: body.message,
      ...(body.account_id ? { account_id: body.account_id } : {}),
    }),
  );

export const handleCancelAutoPlug = (input: PostIdInput) =>
  jsonCall("cancel auto-plug", () => postsApi.cancelAutoPlug(input.post_id), "Auto-plug cancelled.");

export const handleSetAutoRepost = ({ post_id, ...body }: SetAutoRepostInput) =>
  jsonCall("set auto-repost", () =>
    postsApi.setAutoRepost(post_id, {
      ...(body.interval_hours !== undefined ? { interval_hours: body.interval_hours } : {}),
      ...(body.max_reposts !== undefined ? { max_reposts: body.max_reposts } : {}),
      ...(body.message !== undefined ? { message: body.message } : {}),
      ...(body.active !== undefined ? { active: body.active } : {}),
    }),
  );

export const handleCancelAutoRepost = (input: PostIdInput) =>
  jsonCall("cancel auto-repost", () => postsApi.cancelAutoRepost(input.post_id), "Auto-repost cancelled.");

export const handleGetPostEvents = (input: PostIdInput) =>
  jsonCall("get post events", () => postsApi.getPostEvents(input.post_id));

export const handleListWebhooks = () => jsonCall("list webhooks", () => webhooksApi.listWebhooks());

export const handleCreateWebhook = (input: CreateWebhookInput) =>
  jsonCall(
    "create webhook",
    () => webhooksApi.createWebhook(input),
    "secret is shown only once: give it to the user to verify webhook signatures.",
  );

export const handleGetWebhook = (input: WebhookIdInput) =>
  jsonCall("get webhook", () => webhooksApi.getWebhook(input.webhook_id));

export const handleUpdateWebhook = ({ webhook_id, ...body }: UpdateWebhookInput) =>
  jsonCall("update webhook", () =>
    webhooksApi.updateWebhook(webhook_id, {
      ...(body.url !== undefined ? { url: body.url } : {}),
      ...(body.events !== undefined ? { events: body.events } : {}),
      ...(body.active !== undefined ? { active: body.active } : {}),
    }),
  );

export const handleDeleteWebhook = (input: WebhookIdInput) =>
  jsonCall(
    "delete webhook",
    async () => {
      // The API answers a delete the same for a webhook that isn't there.
      await webhooksApi.getWebhook(input.webhook_id);
      await webhooksApi.deleteWebhook(input.webhook_id);
    },
    "Webhook deleted.",
  );

export const handleListWebhookDeliveries = ({ webhook_id, ...query }: ListWebhookDeliveriesInput) =>
  jsonCall("list webhook deliveries", () =>
    webhooksApi.listWebhookDeliveries(webhook_id, {
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.before !== undefined ? { before: query.before } : {}),
    }),
  );

export const handleTestWebhook = (input: WebhookIdInput) =>
  jsonCall("test webhook", () => webhooksApi.testWebhook(input.webhook_id));
