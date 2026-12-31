import { uploadFile, type UploadCategory, type UploadedFile } from '@/lib/uploadFile';

/**
 * Progress-reporting upload. All upload surfaces now share the signed
 * direct-to-Cloudinary flow in uploadFile; this wrapper keeps the
 * existing call sites (Motion, UploadCenter) unchanged.
 */
export function uploadWithProgress(
  file: File,
  category: UploadCategory,
  onProgress: (pct: number) => void,
): Promise<UploadedFile> {
  return uploadFile(file, category, onProgress);
}
