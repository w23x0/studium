import type { ImageUploadResponse } from '../shared/protocol-images.ts';
import { authenticatedUrl, call } from './api.ts';

/** 学习对话的发话图片；不进入项目资料库。 */
export async function uploadMessageImages(sessionId: string, files: File[]) {
  const form = new FormData();
  for (const file of files) form.append('files', file, file.name);
  const result = await call<ImageUploadResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/images`,
    {
      method: 'POST',
      body: form,
    },
  );
  return result.images;
}

export function messageImageUrl(sessionId: string, imageId: string): string {
  return authenticatedUrl(
    `/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(imageId)}`,
  );
}
