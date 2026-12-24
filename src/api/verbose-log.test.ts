import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_MCP_VERBOSE = "true";

const { apiClient } = await import("./client.js");

const realFetch = globalThis.fetch;
const realError = console.error;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

it("logs an upload by path only", async () => {
  const lines: string[] = [];
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
  await apiClient.putRaw("https://storage.test/uploads/a.png?X-Test=fixture", Buffer.from("x"), "image/png");
  assert.match(lines.join("\n"), /PUT https:\/\/storage\.test\/uploads\/a\.png/);
  assert.doesNotMatch(lines.join("\n"), /fixture/);
});
