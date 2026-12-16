/**
 * `publish_post` PATCHes the post and then publishes it with an empty body,
 * so the derived Idempotency-Key has to carry what the call changed: a call
 * that fixes the post must not get the first call's stored answer replayed.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { handlePublishPost } = await import("./handlers.js");

const POST = "9b2c1a7e-0000-4000-8000-000000000001";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const MEDIA_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEDIA_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const realFetch = globalThis.fetch;
let publishKeys: (string | undefined)[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  publishKeys = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname === `/v1/posts/${POST}`) {
      return json({
        id: POST,
        content: "Launch",
        status: "draft",
        media_ids: [],
        platforms: [{ connected_account_id: ACCOUNT, platform: "twitter_x" }],
      });
    }
    if (method === "GET" && url.pathname === "/v1/accounts") {
      return json({
        data: [{ id: ACCOUNT, platform: "twitter_x", username: "me", is_active: true, token_status: "active" }],
      });
    }
    if (method === "GET" && url.pathname.startsWith("/v1/media/")) {
      return json({ id: url.pathname.split("/").pop(), content_type: "image/png" });
    }
    if (method === "PATCH" && url.pathname === `/v1/posts/${POST}`) {
      return json({ id: POST });
    }
    if (method === "POST" && url.pathname === `/v1/posts/${POST}/publish`) {
      publishKeys.push((init?.headers as Record<string, string>)["Idempotency-Key"]);
      return json({ tracking_id: "t1", status: "queued", stream_url: "/v1/jobs/t1/stream" }, 202);
    }
    return json({ error: { code: "not_found", message: `unexpected ${method} ${url.pathname}` } }, 404);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("publish_post idempotency key", () => {
  it("sends a new key when the retry attaches different media", async () => {
    const first = await handlePublishPost({ post_id: POST, media: [MEDIA_A] });
    const second = await handlePublishPost({ post_id: POST, media: [MEDIA_B] });
    assert.equal(first.isError, false);
    assert.equal(second.isError, false);
    assert.equal(publishKeys.length, 2);
    assert.notEqual(publishKeys[0], publishKeys[1]);
  });

  it("sends the same key when the identical call is retried", async () => {
    await handlePublishPost({ post_id: POST, media: [MEDIA_A] });
    await handlePublishPost({ post_id: POST, media: [MEDIA_A] });
    assert.equal(publishKeys.length, 2);
    assert.equal(publishKeys[0], publishKeys[1]);
  });

  it("uses the caller's key unchanged", async () => {
    await handlePublishPost({ post_id: POST, media: [MEDIA_A], idempotency_key: "agent-key" });
    assert.deepEqual(publishKeys, ["agent-key"]);
  });
});
