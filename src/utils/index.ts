import dns from "node:dns/promises";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { guessMimeType } from "./logger.js";

export { guessMimeType, isUuid, sleep, formatToolError, logVerbose, truncate } from "./logger.js";

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
/** Longest wait for the response headers, and for each next chunk of the body. */
const URL_IDLE_TIMEOUT_MS = 60_000;
/** Redirect hops followed for a media URL; each hop's host is checked again. */
const MAX_URL_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

export type ResolvedMediaFile = {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  size: number;
  source: "file_path" | "url" | "data";
};

/** Lowercased MIME type; the common non-standard `image/jpg` is read as `image/jpeg`. */
export function normalizeMimeType(mimeType: string | null | undefined): string | undefined {
  const value = mimeType?.split(";")[0]?.trim().toLowerCase();
  if (!value) return undefined;
  return value === "image/jpg" ? "image/jpeg" : value;
}

function maxBytesForMime(mimeType: string): number {
  return mimeType.startsWith("video/") ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
}

function assertSupportedMime(mimeType: string, label: string): void {
  if (!ALLOWED_MIME.has(mimeType)) {
    throw new Error(
      `Unsupported type "${mimeType}" for ${label}. Supported: jpg, png, gif, webp, mp4, mov, webm`,
    );
  }
}

/**
 * The type the bytes say, or null when they are none we accept. An MP4 and a
 * MOV start alike, so a declared video type is kept for those.
 */
function sniffMediaType(buffer: Buffer, declared: string): string | null {
  const ascii = (start: number, end: number) => buffer.toString("latin1", start, end);
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (ascii(0, 4) === "\x89PNG") return "image/png";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 4) === "\x1a\x45\xdf\xa3") return "video/webm";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^(hei|hev|mif|msf|avi)/.test(brand)) return null; // HEIC and AVIF photos
    if (declared === "video/mp4" || declared === "video/quicktime") return declared;
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

/**
 * Type and filename as the contents have them. The API compares the declared
 * type with the bytes after the upload, so a CDN's WebP behind photo.jpg was
 * uploaded and then refused with nothing the caller could change.
 */
function describeMedia(buffer: Buffer, declared: string, filename: string): { mimeType: string; filename: string } {
  const mimeType = sniffMediaType(buffer, declared);
  if (!mimeType) {
    throw new Error(
      `"${filename}" is not an image or video Social0 accepts, whatever its name or type says. Supported: jpg, png, gif, webp, mp4, mov, webm (HEIC and AVIF photos need converting first).`,
    );
  }
  const name = basename(filename);
  return {
    mimeType,
    filename: guessMimeType(name) === mimeType ? name : `${name.replace(/\.[^.]*$/, "") || "upload"}.${EXTENSIONS[mimeType]}`,
  };
}

function assertSize(buffer: Buffer, mimeType: string): void {
  const max = maxBytesForMime(mimeType);
  if (buffer.byteLength > max) {
    throw new Error(
      `File too large (${Math.round(buffer.byteLength / (1024 * 1024))}MB). Max ${
        mimeType.startsWith("video/") ? "500MB" : "50MB"
      }.`,
    );
  }
}

function filenameFromUrl(url: URL): string | null {
  const name = basename(url.pathname);
  return name && name.includes(".") ? name : null;
}

/** IPv4 dotted quad in a loopback, private, link-local, CGNAT or "this" network. */
function isBlockedIpv4(host: string): boolean {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const parts = ipv4.slice(1).map((p) => Number(p));
  if (parts.some((n) => n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // Carrier-grade NAT; some clouds serve instance metadata here (100.100.100.200).
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * IPv6 literal (brackets removed) that is unspecified, loopback, unique-local,
 * link-local, site-local, or an IPv4-mapped, IPv4-compatible or NAT64 address
 * of a blocked IPv4 host. URL parsing
 * normalizes `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so both forms are read.
 */
function isBlockedIpv6(host: string): boolean {
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  const mapped = /^(?:::ffff:|64:ff9b::|::)([0-9a-f]{1,4}:[0-9a-f]{1,4}|[\d.]+)$/.exec(host) ?? /^::ffff:(.+)$/.exec(host);
  if (mapped?.[1]) {
    const tail = mapped[1];
    if (tail.includes(".")) return isBlockedIpv4(tail);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hex?.[1] && hex[2]) {
      const hi = Number.parseInt(hex[1], 16);
      const lo = Number.parseInt(hex[2], 16);
      return isBlockedIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return true;
  }
  const first = host.split(":")[0] ?? "";
  if (/^f[cd][0-9a-f]{0,2}$/.test(first) && first.length === 4) return true; // fc00::/7
  if (/^fe[89a-f][0-9a-f]$/.test(first)) return true; // fe80::/10, fec0::/10
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0") {
    return true;
  }
  return isBlockedIpv4(host) || isBlockedIpv6(host);
}

/** A media URL refused or failed for a reason already worded for the model. */
class MediaUrlError extends Error {
  override name = "MediaUrlError";
}

function assertFetchableUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MediaUrlError("Only http(s) URLs are supported.");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new MediaUrlError("URL host is not allowed (localhost / private network).");
  }
}

/**
 * A public name can point at a private address. A name that does not resolve
 * here is left to fetch, which may go through a proxy that can.
 */
async function assertPublicAddress(url: URL): Promise<void> {
  const addresses = await dns.lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true }).catch(() => []);
  if (addresses.some(({ address }) => isBlockedHostname(address))) {
    throw new MediaUrlError("URL host is not allowed (it resolves to a private network address).");
  }
}

/**
 * GET a media URL, following redirects by hand so every hop's host is checked:
 * with `redirect: "follow"` a public URL could bounce the server to a private
 * address (cloud metadata, the user's LAN) and the bytes would be uploaded and
 * possibly published. The caller owns `controller` (it aborts on idle).
 */
async function fetchPublicUrl(
  start: URL,
  controller: AbortController,
): Promise<{ response: Response; finalUrl: URL }> {
  let current = start;
  for (let hop = 0; ; hop += 1) {
    assertFetchableUrl(current);
    await assertPublicAddress(current);
    const response = await fetch(current, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { Accept: "image/*,video/*,*/*" },
    });
    if (!REDIRECT_STATUSES.has(response.status)) return { response, finalUrl: current };

    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (!location) {
      throw new MediaUrlError(`Download failed: HTTP ${response.status} redirect without a Location header.`);
    }
    if (hop >= MAX_URL_REDIRECTS) {
      throw new MediaUrlError(`Download failed: more than ${MAX_URL_REDIRECTS} redirects.`);
    }
    try {
      current = new URL(location, current);
    } catch {
      throw new MediaUrlError(`Download failed: invalid redirect Location "${location}".`);
    }
  }
}

/**
 * The response body, refusing it once it passes `maxBytes` instead of holding
 * an unbounded download in memory. `onChunk` runs per chunk (idle timer).
 */
async function readBodyCapped(
  response: Response,
  maxBytes: number,
  tooLarge: () => Error,
  onChunk: () => void,
): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk();
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export async function readLocalFile(filePath: string): Promise<ResolvedMediaFile> {
  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const mimeType = guessMimeType(filePath);
  if (!mimeType) {
    throw new Error(
      `Unsupported file type for "${basename(filePath)}". Supported: jpg, png, gif, webp, mp4, mov, webm`,
    );
  }

  const buffer = await readFile(filePath);
  const media = describeMedia(buffer, mimeType, basename(filePath));
  assertSize(buffer, media.mimeType);
  return {
    buffer,
    ...media,
    size: buffer.byteLength,
    source: "file_path",
  };
}

export async function readMediaFromUrl(
  url: string,
  options?: { filename?: string; mimeType?: string },
): Promise<ResolvedMediaFile> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  assertFetchableUrl(parsed);

  // One deadline for the headers, then restarted on every body chunk, so a
  // slow but moving download of a large video is not cut off while a stalled
  // one cannot hang the tool call.
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), URL_IDLE_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), URL_IDLE_TIMEOUT_MS);
  };
  const timedOut = () => new Error(`Timed out downloading media URL (no data for ${URL_IDLE_TIMEOUT_MS / 1000}s).`);

  try {
    let fetched: { response: Response; finalUrl: URL };
    try {
      fetched = await fetchPublicUrl(parsed, controller);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw timedOut();
      if (error instanceof MediaUrlError) throw error;
      throw new Error(
        `Failed to download URL: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const { response, finalUrl } = fetched;

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Download failed with HTTP ${response.status} for ${url}`);
    }

    const filename =
      options?.filename?.trim() || filenameFromUrl(parsed) || filenameFromUrl(finalUrl) || "download.bin";
    const headerType = normalizeMimeType(response.headers.get("content-type"));
    // Share links often end in photo.jpg but serve a page about the photo.
    if (headerType === "text/html") {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`The URL returned a web page, not a media file. Use a direct link to the file: ${url}`);
    }
    const mimeType =
      normalizeMimeType(options?.mimeType) ||
      guessMimeType(filename) ||
      (headerType && ALLOWED_MIME.has(headerType) ? headerType : null);

    if (!mimeType) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Could not determine media type for URL. Pass filename (e.g. photo.png) or mime_type.`,
      );
    }
    try {
      assertSupportedMime(mimeType, "url");
    } catch (error) {
      await response.body?.cancel().catch(() => undefined);
      throw error;
    }

    const maxBytes = maxBytesForMime(mimeType);
    const maxLabel = mimeType.startsWith("video/") ? "500MB" : "50MB";
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Remote file too large (Content-Length ${contentLength}). Max ${maxLabel}.`);
    }

    let buffer: Buffer;
    try {
      buffer = await readBodyCapped(
        response,
        maxBytes,
        () => new Error(`Remote file too large (over ${maxLabel}).`),
        touch,
      );
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw timedOut();
      throw error;
    }
    if (buffer.byteLength === 0) {
      throw new Error(`Download returned an empty file for ${url}`);
    }

    const media = describeMedia(buffer, mimeType, filename);
    assertSize(buffer, media.mimeType);
    return {
      buffer,
      ...media,
      size: buffer.byteLength,
      source: "url",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function readMediaFromBase64(input: {
  data: string;
  filename?: string;
  mimeType?: string;
}): ResolvedMediaFile {
  let raw = input.data.trim();
  let mimeFromDataUrl: string | undefined;
  const dataUrl = /^data:([^;,]+)?((?:;[^;,]*)*),(.*)$/is.exec(raw);
  if (dataUrl) {
    mimeFromDataUrl = normalizeMimeType(dataUrl[1]);
    raw = /;base64$/i.test(dataUrl[2] ?? "") ? (dataUrl[3] ?? "") : "(not base64)";
  }

  raw = raw.replace(/\s+/g, "");
  // Buffer.from never throws on bad base64: it skips what it cannot read.
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(raw)) {
    throw new Error("Invalid base64 data. Send the file's bytes as base64, or a data:<type>;base64,... URL.");
  }
  const buffer = Buffer.from(raw, "base64");
  if (buffer.byteLength === 0) {
    throw new Error("Decoded base64 payload is empty.");
  }

  const filename = input.filename?.trim() || "upload.bin";
  const mimeType =
    normalizeMimeType(input.mimeType) ||
    mimeFromDataUrl ||
    guessMimeType(filename) ||
    null;

  if (!mimeType) {
    throw new Error(
      "Could not determine media type for base64 data. Pass filename with extension or mime_type.",
    );
  }
  assertSupportedMime(mimeType, "data");
  const media = describeMedia(buffer, mimeType, filename);
  assertSize(buffer, media.mimeType);

  return {
    buffer,
    ...media,
    size: buffer.byteLength,
    source: "data",
  };
}

export async function resolveUploadMediaInput(input: {
  file_path?: string;
  url?: string;
  data?: string;
  filename?: string;
  mime_type?: string;
}): Promise<ResolvedMediaFile> {
  if (input.file_path) {
    return readLocalFile(input.file_path);
  }
  if (input.url) {
    return readMediaFromUrl(input.url, {
      ...(input.filename ? { filename: input.filename } : {}),
      ...(input.mime_type ? { mimeType: input.mime_type } : {}),
    });
  }
  if (input.data) {
    return readMediaFromBase64({
      data: input.data,
      ...(input.filename ? { filename: input.filename } : {}),
      ...(input.mime_type ? { mimeType: input.mime_type } : {}),
    });
  }
  throw new Error("Provide exactly one of: file_path, url, or data.");
}

export function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number.parseInt(header, 10);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}
