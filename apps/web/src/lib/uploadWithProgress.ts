import { apiUrl, getStoredRefreshToken, getStoredToken, refreshAccessToken } from '@/lib/api';
import {
  assertUploadableFile,
  parseUploadedFile,
  uploadErrorMessage,
  type UploadCategory,
  type UploadedFile,
} from '@/lib/uploadFile';

/**
 * Same POST /api/upload contract as uploadFile ("file" + "category"
 * multipart fields, browser-generated boundary), with real progress.
 * Access tokens live 15 minutes, so a 401 refreshes once and retries —
 * previously this helper sent whatever stale token it captured and
 * reported every failure as a generic "Upload failed".
 */
export function uploadWithProgress(
  file: File,
  category: UploadCategory,
  onProgress: (pct: number) => void,
): Promise<UploadedFile> {
  assertUploadableFile(file, category);

  const attempt = (token: string | null): Promise<UploadedFile> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('category', category);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
      xhr.onload = () => {
        let data: unknown = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          /* handled below */
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(parseUploadedFile(data));
          } catch (error) {
            reject(error instanceof Error ? error : new Error('Invalid upload response'));
          }
        } else {
          const error = new Error(uploadErrorMessage(xhr.status, data)) as Error & { status?: number };
          error.status = xhr.status;
          reject(error);
        }
      };
      xhr.onerror = () =>
        reject(new Error('Upload failed: could not reach the server. Check your connection and try again.'));
      xhr.open('POST', apiUrl('/api/upload'));
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.send(form);
    });

  return attempt(getStoredToken()).catch(async (error: Error & { status?: number }) => {
    if (error.status !== 401 || !getStoredRefreshToken()) throw error;
    const newToken = await refreshAccessToken();
    if (!newToken) throw error;
    onProgress(0);
    return attempt(newToken);
  });
}
