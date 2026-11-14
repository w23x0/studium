/** 对话附件只依附于发话，不自动变成项目资料。 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_TYPES)[number];
export const MAX_MESSAGE_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_UPLOAD_BYTES = MAX_MESSAGE_IMAGES * MAX_IMAGE_BYTES;

export interface MessageImage {
  id: string;
  name: string;
  mimeType: ImageMediaType;
  bytes: number;
  width: number;
  height: number;
}

export interface ImageUploadResponse {
  images: MessageImage[];
}

/** 沙盒只读副本使用固定文件名，扩展名来自已经核对的实际格式。 */
export function messageImageFile(image: Pick<MessageImage, 'id' | 'mimeType'>): string {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[
    image.mimeType
  ];
  return `${image.id}.${ext}`;
}
