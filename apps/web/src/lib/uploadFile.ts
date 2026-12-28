import { apiFetch, mediaUrl } from '@/lib/api';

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

export const MAX_UPLOAD_SIZE = 50 * 1024 * 1024;

/** Extract the server's real error reason; never replace it with a generic message. */
export function uploadErrorMessage(status: number, data: unknown): string {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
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

export const SPARK_VIDEO_MAX_SIZE = 25 * 1024 * 1024;

export function assertUploadableFile(file: File, category: UploadCategory = 'general'): void {
  if (file.size <= 0) throw new Error('That file is empty. Please choose another file.');
  // Spark video has its own 25MB cap, separate from Motion's 50MB.
  if (category === 'spark' && file.type.startsWith('video/') && file.size > SPARK_VIDEO_MAX_SIZE) {
    throw new Error('Spark video exceeds the 25 MB limit.');
  }
  if (file.size > MAX_UPLOAD_SIZE) throw new Error('File exceeds the 50 MB limit.');
  if (!file.type) throw new Error('Could not determine the file type. Please choose another file.');
}

/**
 * Upload one file to POST /api/upload.
 * Field contract with the API: multipart field "file" + text field "category".
 * Do NOT set Content-Type manually: the browser must generate
 * multipart/form-data with its boundary, or multer cannot parse the body.
 * Auth + 401 refresh-and-retry are handled by apiFetch.
 */
export async function uploadFile(file: File, category: UploadCategory = 'general'): Promise<UploadedFile> {
  assertUploadableFile(file, category);

  const formData = new FormData();
  formData.append('file', file, file.name);
  formData.append('category', category);

  let response: Response;
  try {
    response = await apiFetch('/api/upload', {
      method: 'POST',
      body: formData,
    });
  } catch {
    throw new Error('Upload failed: could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    throw new Error(uploadErrorMessage(response.status, data));
  }
  return parseUploadedFile(data);
}
