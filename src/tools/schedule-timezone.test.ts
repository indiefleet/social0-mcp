/** `timezone` on the schedule tools: what reaches /v1, and what the reply warns about. */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { scheduleTime } = await import("../lib/schedule-time.js");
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

describe("scheduleTime", () => {
  it("sends timezone only with a local time, without a warning", () => {
    assert.deepEqual(scheduleTime("2026-07-20T09:00:00", "America/New_York"), { timezone: "America/New_York" });
    assert.deepEqual(scheduleTime("2026-07-20T09:00", "default"), { timezone: "default" });
  });

  it("says nothing about an explicit instant or +default", () => {
    for (const at of ["2026-07-20T09:00:00Z", "2026-07-20T09:00:00.000-04:00", "2026-07-20T09:00:00+default"]) {
      assert.deepEqual(scheduleTime(at, undefined), {}, at);
      assert.deepEqual(scheduleTime(at, ""), {}, at);
    }
  });

  it("warns that a local time was read in the dashboard timezone", () => {
    assert.match(String(scheduleTime("2026-07-20T09:00:00", undefined).warning), /dashboard timezone/);
  });

  it("warns and drops a timezone the API would ignore", () => {
    for (const at of ["2026-07-20T09:00:00Z", "2026-07-20T09:00:00+05:30", "2026-07-20T09:00:00+default"]) {
      const result = scheduleTime(at, "Mars/Olympus");
      assert.equal(result.timezone, undefined, at);
      assert.match(String(result.warning), /was ignored/, at);
    }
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

  it("still schedules the inputs that worked before, and warns", async () => {
    const client = await connect();
    for (const [args, body, warning] of [
      [{ scheduled_at: "2026-07-20T09:00:00" }, { scheduledAt: "2026-07-20T09:00:00" }, /dashboard timezone/],
      [{ scheduled_at: "2026-07-20T09:00:00Z", timezone: "Asia/Kolkata" }, { scheduledAt: "2026-07-20T09:00:00Z" }, /was ignored/],
      [{ scheduled_at: "2026-07-20T09:00:00+default" }, { scheduledAt: "2026-07-20T09:00:00+default" }, undefined],
    ] as const) {
      sent = [];
      const result = await client.callTool({ name: "schedule_post", arguments: { post_id: POST, ...args } });
      assert.equal(result.isError, false, text(result));
      assert.deepEqual(sent.find((c) => c.path === `/v1/posts/${POST}/schedule`)?.body, body);
      const reply = JSON.parse(text(result)) as { warning?: string };
      if (warning) assert.match(String(reply.warning), warning);
      else assert.equal(reply.warning, undefined);
    }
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
