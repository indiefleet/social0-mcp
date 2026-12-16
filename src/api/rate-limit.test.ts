/**
 * A 429 with a long Retry-After (the hourly publish budget) used to be slept
 * on inside the tool call, then re-sent: the host had long timed out, and the
 * late request could post after the model had already retried.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "3";

const { MAX_AUTO_RETRY_WAIT_MS, Social0ApiError, rateLimitBackoffMs } = await import("./client.js");
const { handlePublishNow } = await import("../tools/handlers.js");

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const realFetch = globalThis.fetch;
let calls = 0;
let replies: Response[] = [];

function limited(retryAfter: string): Response {
  return new Response(
    JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Publish limit reached." } }),
    { status: 429, headers: { "Content-Type": "application/json", "Retry-After": retryAfter } },
  );
}

beforeEach(() => {
  calls = 0;
  replies = [];
  globalThis.fetch = (async () => {
    calls += 1;
    const next = replies.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("429 handling", () => {
  it("returns a long Retry-After to the model at once instead of sleeping on it", async () => {
    replies.push(limited("3000"));
    const started = Date.now();
    const result = await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] });
    assert.ok(Date.now() - started < 2000, "must not wait out the Retry-After");
    assert.equal(calls, 1, "must not re-send the publish");
    assert.equal(result.isError, true);
    const text = (result.content[0] as { text: string }).text;
    assert.match(text, /Retry after 3000 seconds/);
  });

  it("still retries a short Retry-After in-process", async () => {
    replies.push(
      limited("0"),
      new Response(JSON.stringify({ post_id: "p", tracking_id: "t", status: "queued", stream_url: "/s" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const result = await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] });
    assert.equal(result.isError, false);
    assert.equal(calls, 2);
  });

  it("decides the wait from the header", () => {
    assert.equal(rateLimitBackoffMs("2", 0), 2000);
    assert.equal(rateLimitBackoffMs(String(MAX_AUTO_RETRY_WAIT_MS / 1000), 0), MAX_AUTO_RETRY_WAIT_MS);
    assert.equal(rateLimitBackoffMs(String(MAX_AUTO_RETRY_WAIT_MS / 1000 + 1), 0), null);
    assert.equal(rateLimitBackoffMs(null, 0), 1000);
    assert.equal(rateLimitBackoffMs(null, 5), 8000);
    assert.equal(rateLimitBackoffMs("garbage", 1), 2000);
    assert.equal(rateLimitBackoffMs(new Date(Date.now() + 3_600_000).toUTCString(), 0), null);
  });

  it("keeps retryAfterSec on the error for the long wait", () => {
    const err = new Social0ApiError("Publish limit reached.", 429, undefined, { retryAfterSec: 3000 });
    assert.match(err.toToolMessage(), /Retry after 3000 seconds/);
  });
});
