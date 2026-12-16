/**
 * list_posts reported "20 of 150" but had no way to ask for the rest: the
 * API pages with `page`, and the tool neither took nor sent it.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { listPostsInputSchema } = await import("../schemas/tools.js");
const { TOOL_DEFINITIONS } = await import("./definitions.js");
const { handleListPosts } = await import("./handlers.js");

const realFetch = globalThis.fetch;
let urls: URL[] = [];
let pagination = { page: 1, limit: 2, total: 5, total_pages: 3 };
let data: unknown[] = [];

beforeEach(() => {
  urls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(new URL(String(input)));
    return new Response(JSON.stringify({ data, pagination }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function post(id: string) {
  return { id, content: `Post ${id}`, status: "draft", scheduled_at: null };
}

function text(result: { content: unknown[] }): string {
  return (result.content[0] as { text: string }).text;
}

describe("list_posts paging", () => {
  it("advertises page", () => {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === "list_posts");
    assert.ok(tool?.inputSchema.properties && "page" in tool.inputSchema.properties);
  });

  it("sends page to /v1 and names the next one", async () => {
    pagination = { page: 2, limit: 2, total: 5, total_pages: 3 };
    data = [post("c"), post("d")];
    const result = await handleListPosts(listPostsInputSchema.parse({ limit: 2, page: 2 }));
    assert.equal(urls[0]?.searchParams.get("page"), "2");
    assert.match(text(result), /2 of 5, page 2 of 3/);
    assert.match(text(result), /page=3/);
  });

  it("does not offer a next page on the last one", async () => {
    pagination = { page: 3, limit: 2, total: 5, total_pages: 3 };
    data = [post("e")];
    const result = await handleListPosts(listPostsInputSchema.parse({ limit: 2, page: 3 }));
    assert.doesNotMatch(text(result), /More posts/);
  });

  it("tells a page past the end apart from no posts at all", async () => {
    pagination = { page: 9, limit: 2, total: 5, total_pages: 3 };
    data = [];
    assert.match(text(await handleListPosts(listPostsInputSchema.parse({ page: 9 }))), /5 matching posts on 3 page/);
    pagination = { page: 1, limit: 20, total: 0, total_pages: 0 };
    assert.match(text(await handleListPosts(listPostsInputSchema.parse({}))), /No posts found/);
  });

  it("refuses page 0", () => {
    assert.equal(listPostsInputSchema.safeParse({ page: 0 }).success, false);
  });
});
