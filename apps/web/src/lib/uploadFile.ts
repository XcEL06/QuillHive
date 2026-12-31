import {
  apiFetch,
  apiUrl,
  getStoredRefreshToken,
  getStoredToken,
  mediaUrl,
  refreshAccessToken,
} from '@/lib/api';

export type UploadCategory =
  | 'general'
  | 'post'
  | 'support'
  | 'profile'
  | 'moderation'
  | 'gallery'
  | 'library'
  | 'group'
  | 'ad'
  | 'message'
  | 'spark'
  | 'motion';

export interface UploadedFile extends Record<string, unknown> {
  id: number;
  url: string;
}

const MB = 1024 * 1024;
export const MAX_UPLOAD_SIZE = 50 * MB;
export const SPARK_VIDEO_MAX_SIZE = 25 * MB;

/**
 * Client caps mirror the server exactly (upload.logic.ts maxUploadBytes)
 * so users get an instant, accurate rejection instead of uploading bytes
 * the server will refuse at finalise.
 */
export function maxUploadBytes(mimeType: string, category: UploadCategory = 'general'): number {
  if (category === 'spark' && mimeType.startsWith('video/')) return SPARK_VIDEO_MAX_SIZE;
  if (category === 'profile' || category === 'group') return 5 * MB;
  if (category === 'support' || category === 'ad') return 10 * MB;
  if (mimeType.startsWith('image/')) return 15 * MB;
  if (mimeType.startsWith('audio/')) return 25 * MB;
  if (mimeType.startsWith('video/')) return MAX_UPLOAD_SIZE;
  return 20 * MB;
}

/** Mirrors the server allowlist (no SVG, no exotic subtypes). */
export const ALLOWED_UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
  'video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/ogg',
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm',
  'audio/mp4', 'audio/x-m4a', 'audio/flac',
  'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json',
  'application/xml', 'text/xml', 'application/rtf', 'text/rtf', 'application/epub+zip',
  'application/zip', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  md: 'text/markdown', csv: 'text/csv', txt: 'text/plain', json: 'application/json',
  xml: 'application/xml', rtf: 'application/rtf', epub: 'application/epub+zip',
  m4a: 'audio/x-m4a', m4v: 'video/x-m4v', mov: 'video/quicktime',
};

/** Some browsers report no MIME type for documents; fall back to extension. */
export function mimeTypeForFile(file: File): string {
  if (file.type) return file.type.split(';')[0].trim().toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXTENSION[ext] ?? '';
}

/** Extract the server's real error reason; never replace it with a generic message. */
export function uploadErrorMessage(status: number, data: unknown): string {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const serverError =
    typeof record.error === 'string' && record.error.trim()
      ? record.error.trim()
      : typeof record.message === 'string' && record.message.trim()
        ? record.message.trim()
        : null;
  if (status === 503 && record.code === 'storage_unconfigured') {
    // Clear, honest UI state: storage is not set up on the server, so no
    // upload can succeed until an admin configures it.
    return `Uploads are unavailable right now: file storage is not configured on the server. Please try again later.${serverError ? ` (${serverError})` : ''}`;
  }
  if (serverError) return serverError;
  // Cloudinary error shape: { error: { message } }
  const nested = record.error as Record<string, unknown> | undefined;
  if (nested && typeof nested.message === 'string' && nested.message.trim()) {
    return `Upload to storage failed: ${nested.message.trim()}`;
  }
  return `Upload failed (${status}). Please try again.`;
}

export function parseUploadedFile(data: unknown): UploadedFile {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const id = Number(record.id) || 0;
  const rawUrl =
    typeof record.url === 'string' && record.url.trim()
      ? record.url.trim()
      : id
        ? `/api/file/${id}`
        : null;
  if (!rawUrl) throw new Error('The upload completed without a file URL. Please try again.');
  return { ...record, id, url: mediaUrl(rawUrl) };
}

export function assertUploadableFile(file: File, category: UploadCategory = 'general'): void {
  if (file.size <= 0) throw new Error('That file is empty. Please choose another file.');
  const mimeType = mimeTypeForFile(file);
  if (!mimeType || !ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) {
    throw new Error(
      'That file type is not allowed. Allowed: images (JPEG, PNG, GIF, WebP, AVIF), video (MP4, MOV, WebM), audio, PDF and common documents.',
    );
  }
  const cap = maxUploadBytes(mimeType, category);
  if (file.size > cap) {
    throw new Error(
      category === 'spark' && mimeType.startsWith('video/')
        ? 'Spark video exceeds the 25 MB limit.'
        : `File exceeds the ${Math.round(cap / MB)} MB limit for this type.`,
    );
  }
}

interface XhrResult {
  status: number;
  data: unknown;
}

function postFormWithProgress(
  url: string,
  form: FormData,
  headers: Record<string, string>,
  onProgress?: (pct: number) => void,
): Promise<XhrResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* handled by caller via status */
      }
      resolve({ status: xhr.status, data });
    };
    xhr.onerror = () =>
      reject(new Error('Upload failed: could not reach the server. Check your connection and try again.'));
    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    // Never set Content-Type manually: the browser must generate the
    // multipart boundary.
    xhr.send(form);
  });
}

async function apiJson(path: string, body: unknown): Promise<{ status: number; data: any }> {
  let response: Response;
  try {
    response = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Upload failed: could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

/** Development-only local path (server says mode:"local"); never production. */
async function uploadViaLocalApi(
  file: File,
  category: UploadCategory,
  onProgress?: (pct: number) => void,
): Promise<UploadedFile> {
  const attempt = async (token: string | null): Promise<UploadedFile> => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('category', category);
    const { status, data } = await postFormWithProgress(
      apiUrl('/api/upload'),
      form,
      token ? { Authorization: `Bearer ${token}` } : {},
      onProgress,
    );
    if (status >= 200 && status < 300) return parseUploadedFile(data);
    const error = new Error(uploadErrorMessage(status, data)) as Error & { status?: number };
    error.status = status;
    throw error;
  };
  return attempt(getStoredToken()).catch(async (error: Error & { status?: number }) => {
    if (error.status !== 401 || !getStoredRefreshToken()) throw error;
    const newToken = await refreshAccessToken();
    if (!newToken) throw error;
    onProgress?.(0);
    return attempt(newToken);
  });
}

/**
 * Upload one file. Production flow (signed direct upload):
 *   1. POST /api/upload/sign      — tiny JSON; server validates, gates,
 *      reserves quota and returns a short-lived Cloudinary signature.
 *   2. XHR file bytes straight to api.cloudinary.com with progress —
 *      bytes never transit our API host.
 *   3. POST /api/upload/finalise  — tiny JSON; server verifies the stored
 *      object via the Cloudinary Admin API before it becomes usable.
 * Local development (explicit server flag) uses the multipart endpoint.
 * Every upload surface goes through here, so all of them get progress.
 */
export async function uploadFile(
  file: File,
  category: UploadCategory = 'general',
  onProgress?: (pct: number) => void,
): Promise<UploadedFile> {
  assertUploadableFile(file, category);
  const mimeType = mimeTypeForFile(file);

  const sign = await apiJson('/api/upload/sign', {
    filename: file.name,
    mimeType,
    sizeBytes: file.size,
    category,
  });
  if (sign.status < 200 || sign.status >= 300) {
    throw new Error(uploadErrorMessage(sign.status, sign.data));
  }

  if (sign.data?.mode === 'local') {
    return uploadViaLocalApi(file, category, onProgress);
  }
  if (sign.data?.mode !== 'cloudinary' || !sign.data.uploadUrl || !sign.data.params || !sign.data.publicId) {
    throw new Error('The upload could not be started. Please try again.');
  }

  const form = new FormData();
  form.append('file', file, file.name);
  for (const [name, value] of Object.entries(sign.data.params as Record<string, unknown>)) {
    form.append(name, String(value));
  }
  // Reserve the last 5% for finalise verification.
  const direct = await postFormWithProgress(sign.data.uploadUrl, form, {}, (pct) =>
    onProgress?.(Math.min(95, Math.round(pct * 0.95))),
  );
  if (direct.status < 200 || direct.status >= 300) {
    throw new Error(uploadErrorMessage(direct.status, direct.data));
  }

  const finalise = await apiJson('/api/upload/finalise', { publicId: sign.data.publicId });
  if (finalise.status < 200 || finalise.status >= 300) {
    throw new Error(uploadErrorMessage(finalise.status, finalise.data));
  }
  onProgress?.(100);
  return parseUploadedFile(finalise.data);
}
