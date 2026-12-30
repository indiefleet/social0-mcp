/** The declared type must match the bytes: the API refuses a mismatch on confirm. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { readLocalFile, readMediaFromBase64, readMediaFromUrl } from "./index.js";

const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4, 1), Buffer.from("WEBPVP8 "), Buffer.alloc(16, 2)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 2)]);
const MOV = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  "), Buffer.alloc(16)]);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function serve(body: Buffer, type: string) {
  globalThis.fetch = (async () => new Response(new Uint8Array(body), { headers: { "Content-Type": type } })) as typeof fetch;
}

describe("media type", () => {
  it("a CDN that answers photo.jpg with WebP uploads as WebP", async () => {
    serve(WEBP, "image/webp");
    const file = await readMediaFromUrl("https://cdn.example.com/photo.jpg");
    assert.equal(file.mimeType, "image/webp");
    assert.equal(file.filename, "photo.webp");
  });

  it("a wrong mime_type or filename does not override the bytes", () => {
    const file = readMediaFromBase64({ data: PNG.toString("base64"), filename: "shot.jpg", mimeType: "image/jpeg" });
    assert.equal(file.mimeType, "image/png");
    assert.equal(file.filename, "shot.png");
  });

  it("a local file is read the same way", async () => {
    const dir = mkdtempSync(join(tmpdir(), "s0-"));
    try {
      writeFileSync(join(dir, "saved.png"), WEBP);
      assert.equal((await readLocalFile(join(dir, "saved.png"))).mimeType, "image/webp");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("keeps the declared video type, which the bytes cannot tell apart", async () => {
    const file = readMediaFromBase64({ data: MOV.toString("base64"), filename: "clip.mov" });
    assert.equal(file.mimeType, "video/quicktime");
    assert.equal(file.filename, "clip.mov");
  });

  it("refuses an error page or JSON served under an image name", async () => {
    serve(Buffer.from('{"error":"expired link"}'), "application/json");
    await assert.rejects(readMediaFromUrl("https://cdn.example.com/photo.jpg"), /not an? .*(image|media)/i);
  });

  it("reads a data URL with extra parameters", () => {
    const file = readMediaFromBase64({ data: `data:image/png;name=a.png;base64,${PNG.toString("base64")}` });
    assert.equal(file.mimeType, "image/png");
    assert.equal(file.size, PNG.length);
  });
});
