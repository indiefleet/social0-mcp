/**
 * What the model reads when /v1 refuses a call. The API puts the field-level
 * reason for a 400 in `error.details`; the tool text used to carry only the
 * generic message ("Invalid request body."), so the model could not tell
 * which argument to fix. Idempotency refusals need wording that stops the
 * model from "fixing" them by changing the call, which would post twice.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";
process.env.SOCIAL0_MAX_RETRIES = "0";

const { Social0ApiError, formatErrorDetails } = await import("./client.js");
const { handlePublishNow } = await import("../tools/handlers.js");

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const realFetch = globalThis.fetch;
let reply: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function text(result: { content: unknown[] }): string {
  return (result.content[0] as { text: string }).text;
}

describe("API error details", () => {
  it("shows the validation issues behind a 400 to the model", async () => {
    reply = {
      status: 400,
      body: {
        error: {
          code: "validation_error",
          message: "Invalid request body.",
          details: { issues: { formErrors: [], fieldErrors: { platforms: ["Invalid uuid"] } } },
        },
      },
    };
    const result = await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] });
    assert.equal(result.isError, true);
    assert.match(text(result), /Invalid request body\./);
    assert.match(text(result), /Details: .*platforms.*Invalid uuid/);
  });

  it("adds nothing when the error has no details", () => {
    const err = new Social0ApiError("Post not found", 404, {
      error: { code: "not_found", message: "Post not found" },
    });
    assert.equal(err.toToolMessage(), "Post not found");
  });

  it("caps very long details", () => {
    const details = formatErrorDetails({
      error: { code: "validation_error", message: "x", details: { blob: "a".repeat(5000) } },
    });
    assert.ok(details);
    assert.ok(details.length <= 1501);
    assert.ok(details.endsWith("…"));
  });

  it("ignores a plain-string error body", () => {
    assert.equal(formatErrorDetails({ error: "Bad gateway" }), undefined);
  });
});

describe("idempotency refusals", () => {
  it("tells the model to wait and retry unchanged on idempotency_conflict", async () => {
    reply = {
      status: 409,
      body: {
        error: { code: "idempotency_conflict", message: "Request with this idempotency key is in progress." },
      },
    };
    const message = text(await handlePublishNow({ content: "Launch", platforms: [ACCOUNT] }));
    assert.match(message, /still running/);
    assert.match(message, /same arguments/);
    assert.match(message, /Do not change the arguments/);
  });

  it("explains idempotency_key_reused", () => {
    const err = new Social0ApiError("This Idempotency-Key was already used with a different request body.", 422, {
      error: { code: "idempotency_key_reused", message: "This Idempotency-Key was already used with a different request body." },
    });
    assert.match(err.toToolMessage(), /new idempotency_key or leave it out/);
  });

  it("reports the status, not the page, when a gateway answers with HTML", async () => {
    globalThis.fetch = (async () =>
      new Response("<!DOCTYPE html><html><body>Bad gateway</body></html>", { status: 502 })) as typeof fetch;
    const result = await handlePublishNow({ content: "x", platforms: [ACCOUNT] });
    assert.equal(result.isError, true);
    assert.match(text(result), /HTTP 502/);
    assert.doesNotMatch(text(result), /<html>/);
  });
});
