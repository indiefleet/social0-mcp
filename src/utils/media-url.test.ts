/**
 * upload_media with `url`: the server downloads the file and uploads it to
 * Social0, so it must not be steerable into private networks (also through a
 * redirect), must not buffer an unbounded body, and must size the storage
 * PUT timeout to the file.
 */

import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

process.env.SOCIAL0_MCP_NO_DOTENV = "true";
process.env.SOCIAL0_API_KEY = "sk_live_test";
process.env.SOCIAL0_API_URL = "http://api.test";

const { isBlockedHostname, normalizeMimeType, readMediaFromBase64, readMediaFromUrl } = await import("./index.js");
const { uploadTimeoutMs } = await import("../api/media.js");
const { storageErrorReason } = await import("../api/client.js");

const realFetch = globalThis.fetch;
let requested: string[] = [];
let replies: Response[] = [];

beforeEach(() => {
  requested = [];
  replies = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requested.push(String(input));
    assert.equal(init?.redirect, "manual", "redirects must be followed by hand");
    const next = replies.shift();
    if (!next) throw new Error(`unexpected request ${String(input)}`);
    return next;
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { Location: location } });
}

function file(body: BodyInit, type = "image/png", headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": type, ...headers } });
}

describe("isBlockedHostname", () => {
  it("blocks loopback, private, link-local and CGNAT IPv4", () => {
    for (const host of ["localhost", "a.localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.100.100.200", "0.0.0.0"]) {
      assert.equal(isBlockedHostname(host), true, host);
    }
  });

  it("blocks IPv6 loopback, ULA, link-local and IPv4-mapped private hosts", () => {
    for (const raw of ["http://[::1]/", "http://[::]/", "http://[fd12:3456::1]/", "http://[fe80::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/", "http://[64:ff9b::7f00:1]/", "http://[::127.0.0.1]/", "http://[fec0::1]/"]) {
      assert.equal(isBlockedHostname(new URL(raw).hostname), true, raw);
    }
  });

  it("allows public hosts", () => {
    for (const raw of ["https://cdn.example.com/a.png", "http://8.8.8.8/", "http://[2606:4700::1111]/", "http://[::ffff:8.8.8.8]/", "http://100.63.0.1/", "http://[fc::1]/"]) {
      assert.equal(isBlockedHostname(new URL(raw).hostname), false, raw);
    }
  });
});

describe("readMediaFromUrl", () => {
  it("refuses a redirect into a private network without fetching it", async () => {
    replies.push(redirect("http://169.254.169.254/latest/meta-data/"));
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/a.png"), /not allowed/);
    assert.deepEqual(requested, ["https://cdn.example.com/a.png"]);
  });

  it("follows a redirect to a public host and names the file from where it landed", async () => {
    replies.push(redirect("/files/photo.png", 301), file(PNG));
    const media = await readMediaFromUrl("https://cdn.example.com/download?id=1");
    assert.equal(requested[1], "https://cdn.example.com/files/photo.png");
    assert.equal(media.filename, "photo.png");
    assert.equal(media.mimeType, "image/png");
    assert.equal(media.size, PNG.byteLength);
  });

  it("gives up after too many redirects", async () => {
    for (let i = 0; i < 6; i += 1) replies.push(redirect(`https://cdn.example.com/r${i}`));
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/a.png"), /more than 5 redirects/);
  });

  it("stops reading a body with no Content-Length once it passes the limit", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sentMb = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sentMb += 1;
        if (sentMb > 200) controller.close();
        else controller.enqueue(chunk);
      },
    });
    replies.push(file(stream));
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/big.png"), /too large \(over 50MB\)/);
    assert.ok(sentMb <= 52, `read ${sentMb}MB before stopping`);
  });

  it("refuses a declared Content-Length over the limit", async () => {
    replies.push(file(PNG, "image/png", { "Content-Length": String(60 * 1024 * 1024) }));
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/a.png"), /Content-Length/);
  });

  it("reads an upper-case or image/jpg mime_type", async () => {
    replies.push(file(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "application/octet-stream"));
    const media = await readMediaFromUrl("https://cdn.example.com/blob", { mimeType: "image/JPG" });
    assert.equal(media.mimeType, "image/jpeg");
  });

  it("refuses a public name that resolves to a private address, on every hop", async () => {
    const lookup = mock.method(dns, "lookup", (async (host: string) =>
      host === "inside.example.com" ? [{ address: "169.254.169.254", family: 4 }] : [{ address: "93.184.215.14", family: 4 }]) as never);
    try {
      await assert.rejects(readMediaFromUrl("https://inside.example.com/a.png"), /private network/);
      replies.push(redirect("https://inside.example.com/a.png"));
      await assert.rejects(readMediaFromUrl("https://cdn.example.com/a.png"), /private network/);
    } finally {
      lookup.mock.restore();
    }
  });

  it("refuses an empty download", async () => {
    replies.push(file(new Uint8Array(0)));
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/a.png"), /empty file/);
  });
});

describe("media helpers", () => {
  it("normalizes MIME types", () => {
    assert.equal(normalizeMimeType(" Image/PNG; charset=binary"), "image/png");
    assert.equal(normalizeMimeType("image/jpg"), "image/jpeg");
    assert.equal(normalizeMimeType(""), undefined);
  });

  it("accepts an upper-case data: URL type", () => {
    const media = readMediaFromBase64({ data: `data:IMAGE/PNG;base64,${PNG.toString("base64")}` });
    assert.equal(media.mimeType, "image/png");
  });

  it("refuses a web page served under an image name", async () => {
    replies.push(file("<!DOCTYPE html><html></html>", "text/html; charset=utf-8"));
    await assert.rejects(readMediaFromUrl("https://share.example.com/photo.jpg?dl=0"), /web page/);
  });

  it("refuses data that is not base64 instead of uploading garbage", () => {
    for (const data of ["/home/user/photo.png is here!", "data:image/png,iVBORw0KGgo=", "<binary>"]) {
      assert.throws(() => readMediaFromBase64({ data, filename: "photo.png" }), /Invalid base64/, data);
    }
    const urlSafe = PNG.toString("base64url");
    assert.deepEqual(readMediaFromBase64({ data: urlSafe, filename: "a.png" }).buffer, PNG);
  });

  it("gives large uploads more than the 30s API timeout", () => {
    assert.equal(uploadTimeoutMs(1024), 30_000);
    assert.ok(uploadTimeoutMs(500 * 1024 * 1024) >= 2000 * 1000);
  });

  it("reads the reason out of a storage XML error", () => {
    assert.equal(
      storageErrorReason("<?xml?><Error><Code>SignatureDoesNotMatch</Code><Message>The signature did not match</Message></Error>"),
      "SignatureDoesNotMatch: The signature did not match",
    );
    assert.equal(storageErrorReason("Forbidden"), undefined);
  });
});
