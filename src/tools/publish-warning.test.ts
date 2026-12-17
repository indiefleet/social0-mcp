/**
 * When only part of a publish fan-out could be queued, the API answers 202
 * with a `warning`. The tools used to drop it and report a plain success, so
 * the model told the user everything was posting and could publish again to
 * "fix" the missing accounts, posting twice to the rest.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { handlePostAgain, handlePublishNow, handlePublishPost } = await import("./handlers.js");

const POST = "9b2c1a7e-0000-4000-8000-000000000001";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const WARNING = "1 of 2 accounts could not be queued (twitter_x: token expired).";

const realFetch = globalThis.fetch;
let responseBody: Record<string, unknown> = {};

beforeEach(() => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(responseBody), {
      status: 202,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function parse(result: { content: unknown[] }): Record<string, unknown> {
  const first = result.content[0] as { text: string };
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("partial publish warning", () => {
  it("publish_now passes the warning through and says not to publish again", async () => {
    responseBody = { post_id: POST, tracking_id: "t1", status: "queued", stream_url: "/s", warning: WARNING };
    const result = await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] });
    const body = parse(result);
    assert.equal(body.warning, WARNING);
    assert.match(String(body.message), /Only part of this post was queued/);
    assert.match(String(body.message), /Do not publish again/);
    assert.match(String(body.message), /tracking_id=t1/);
  });

  it("publish_post passes the warning through", async () => {
    responseBody = { tracking_id: "t2", status: "queued", stream_url: "/s", warning: WARNING };
    const body = parse(await handlePublishPost({ post_id: POST }));
    assert.equal(body.warning, WARNING);
    assert.match(String(body.message), /tracking_id=t2/);
  });

  it("post_again says not to publish again when part of it was not queued", async () => {
    responseBody = { post_id: POST, tracking_id: "t4", stream_url: "/s", warning: WARNING };
    const body = parse(await handlePostAgain({ post_id: POST }));
    assert.equal(body.warning, WARNING);
    assert.match(String(body.message), /Do not publish again/);
  });

  it("reports a plain start when there is no warning", async () => {
    responseBody = { post_id: POST, tracking_id: "t3", status: "queued", stream_url: "/s" };
    const body = parse(await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] }));
    assert.equal("warning" in body, false);
    assert.match(String(body.message), /^Post created and publishing started\. Use get_publish_status with tracking_id=t3/);
  });
});
