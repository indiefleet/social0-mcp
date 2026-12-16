/**
 * scheduled_at without an offset is read by /v1 in the user's dashboard
 * timezone, and a time with an offset makes /v1 ignore `timezone`. The tools
 * did not expose `timezone` and accepted any string, so "9am" sent without
 * a Z silently landed hours away from what the agent meant.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { scheduleContentInputSchema, schedulePostInputSchema } = await import("../schemas/tools.js");
const { scheduleTimeIssue } = await import("../lib/schedule-time.js");
const { createMcpServer } = await import("./index.js");

const POST = "9b2c1a7e-0000-4000-8000-000000000001";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";

const realFetch = globalThis.fetch;
let sent: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(
      JSON.stringify({ post_id: POST, scheduled_at: "2026-07-20T13:00:00.000Z", status: "scheduled" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function connect() {
  const server = createMcpServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

function text(result: unknown): string {
  return ((result as { content: { text: string }[] }).content[0] ?? { text: "" }).text;
}

describe("scheduleTimeIssue", () => {
  it("accepts an instant with Z or an offset", () => {
    assert.equal(scheduleTimeIssue("2026-07-20T09:00:00Z", undefined), null);
    assert.equal(scheduleTimeIssue("2026-07-20T09:00:00.000Z", undefined), null);
    assert.equal(scheduleTimeIssue("2026-07-20T09:00:00-04:00", undefined), null);
  });

  it("accepts a local time with an IANA timezone or default", () => {
    assert.equal(scheduleTimeIssue("2026-07-20T09:00:00", "America/New_York"), null);
    assert.equal(scheduleTimeIssue("2026-07-20T09:00", "Asia/Kolkata"), null);
    assert.equal(scheduleTimeIssue("2026-07-20T09:00:00.500", "default"), null);
  });

  it("refuses a local time with no timezone", () => {
    assert.match(String(scheduleTimeIssue("2026-07-20T09:00:00", undefined)), /no UTC offset/);
  });

  it("refuses an offset together with a timezone the API would ignore", () => {
    assert.match(String(scheduleTimeIssue("2026-07-20T09:00:00Z", "America/New_York")), /would be ignored/);
  });

  it("refuses an unknown timezone and a non-ISO time", () => {
    assert.match(String(scheduleTimeIssue("2026-07-20T09:00:00", "Mars/Olympus")), /Unknown timezone/);
    assert.match(String(scheduleTimeIssue("tomorrow 9am", undefined)), /not an ISO 8601/);
    assert.match(String(scheduleTimeIssue("2026-07-20", undefined)), /not an ISO 8601/);
  });
});

describe("schedule input schemas", () => {
  it("puts the problem on scheduled_at", () => {
    const parsed = schedulePostInputSchema.safeParse({ post_id: POST, scheduled_at: "2026-07-20T09:00:00" });
    assert.equal(parsed.success, false);
    assert.deepEqual(parsed.error?.issues[0]?.path, ["scheduled_at"]);
  });

  it("keeps timezone on schedule_content", () => {
    const parsed = scheduleContentInputSchema.parse({
      content: "Launch",
      platforms: [ACCOUNT],
      scheduled_at: "2026-07-20T09:00:00",
      timezone: "America/New_York",
    });
    assert.equal(parsed.timezone, "America/New_York");
  });
});

describe("schedule tools over /v1", () => {
  it("advertises timezone on both schedule tools", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const name of ["schedule_post", "schedule_content"]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool?.inputSchema.properties && "timezone" in tool.inputSchema.properties, name);
    }
  });

  it("sends a local time and its timezone to /v1 for schedule_content", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "schedule_content",
      arguments: {
        content: "Launch",
        platforms: [ACCOUNT],
        scheduled_at: "2026-07-20T09:00:00",
        timezone: "America/New_York",
      },
    });
    assert.equal(result.isError, false, text(result));
    const call = sent.find((c) => c.path === "/v1/posts/schedule");
    assert.deepEqual(
      { scheduledAt: (call?.body as Record<string, unknown>).scheduledAt, timezone: (call?.body as Record<string, unknown>).timezone },
      { scheduledAt: "2026-07-20T09:00:00", timezone: "America/New_York" },
    );
    assert.match(text(result), /2026-07-20T13:00:00\.000Z \(UTC\)/);
  });

  it("sends timezone for schedule_post", async () => {
    const client = await connect();
    await client.callTool({
      name: "schedule_post",
      arguments: { post_id: POST, scheduled_at: "2026-07-20T09:00", timezone: "default" },
    });
    const call = sent.find((c) => c.path === `/v1/posts/${POST}/schedule`);
    assert.deepEqual(call?.body, { scheduledAt: "2026-07-20T09:00", timezone: "default" });
  });

  it("does not call /v1 for an ambiguous time", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "schedule_content",
      arguments: { content: "Launch", platforms: [ACCOUNT], scheduled_at: "2026-07-20T09:00:00" },
    });
    assert.equal(result.isError, true);
    assert.match(text(result), /scheduled_at: .*no UTC offset/);
    assert.equal(sent.length, 0);
  });

  it("still sends a UTC instant unchanged and without timezone", async () => {
    const client = await connect();
    await client.callTool({
      name: "schedule_post",
      arguments: { post_id: POST, scheduled_at: "2026-07-20T09:00:00.000Z" },
    });
    const call = sent.find((c) => c.path === `/v1/posts/${POST}/schedule`);
    assert.deepEqual(call?.body, { scheduledAt: "2026-07-20T09:00:00.000Z" });
  });
});
