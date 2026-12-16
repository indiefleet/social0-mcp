import type { MediaUploadResult } from "../types/index.js";
import { config } from "../config.js";
import { apiClient } from "./client.js";

interface PresignResponse {
  upload_url: string;
  key: string;
  storage_filename: string;
}

export async function presignUpload(input: {
  filename: string;
  contentType: string;
  fileSize: number;
}): Promise<PresignResponse> {
  return apiClient.post<PresignResponse>("/media/presign", {
    filename: input.filename,
    content_type: input.contentType,
    size_bytes: input.fileSize,
  });
}

export async function confirmUpload(input: {
  key: string;
  storageFilename: string;
  originalFilename: string;
  contentType: string;
  fileSize: number;
}): Promise<MediaUploadResult> {
  return apiClient.post<MediaUploadResult>("/media/confirm", {
    key: input.key,
    storage_filename: input.storageFilename,
    original_filename: input.originalFilename,
    content_type: input.contentType,
    size_bytes: input.fileSize,
  });
}

/**
 * Slowest upload speed the storage PUT is allowed before it is aborted
 * (256 KiB/s, about 2 Mbit/s). The PUT used the 30s API timeout whatever the
 * size, so any video over roughly 30s of upload time failed with "Media
 * upload timed out" on an ordinary connection.
 */
const MIN_UPLOAD_BYTES_PER_SEC = 256 * 1024;

/** Timeout for the presigned PUT of `bytes`: the API timeout, or longer for big files. */
export function uploadTimeoutMs(bytes: number): number {
  return Math.max(config.requestTimeoutMs, Math.ceil(bytes / MIN_UPLOAD_BYTES_PER_SEC) * 1000);
}

export async function uploadMediaBuffer(input: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}): Promise<MediaUploadResult> {
  const presign = await presignUpload({
    filename: input.filename,
    contentType: input.mimeType,
    fileSize: input.buffer.byteLength,
  });

  await apiClient.putRaw(
    presign.upload_url,
    input.buffer,
    input.mimeType,
    uploadTimeoutMs(input.buffer.byteLength),
  );

  return confirmUpload({
    key: presign.key,
    storageFilename: presign.storage_filename,
    originalFilename: input.filename,
    contentType: input.mimeType,
    fileSize: input.buffer.byteLength,
  });
}

export async function getMedia(mediaId: string): Promise<{
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  url: string | null;
}> {
  return apiClient.get(`/media/${mediaId}`);
}
