// 图片草稿只存已上传图片的引用，原件由服务保存，不把 base64 图片塞进浏览器存储。
import { IMAGE_TYPES, type MessageImage } from '../../../shared/protocol-images.ts';

const prefix = 'studium-image-draft:v1:';
const memory = new Map<string, MessageImage[]>();
const listeners = new Map<string, Set<(images: MessageImage[]) => void>>();

export function loadImageDraft(key: string): MessageImage[] {
  if (memory.has(key)) return memory.get(key) ?? [];
  try {
    const raw = localStorage.getItem(prefix + key);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    const images = Array.isArray(parsed) ? (parsed as unknown[]).filter(isImage) : [];
    memory.set(key, images);
    return images;
  } catch {
    // 浏览器不允许存储或旧值损坏时，仍能在当前页面添加图片。
    return [];
  }
}

function isImage(value: unknown): value is MessageImage {
  if (value === null || typeof value !== 'object') return false;
  const image = value as Record<string, unknown>;
  return (
    typeof image.id === 'string' &&
    typeof image.name === 'string' &&
    IMAGE_TYPES.some((type) => type === image.mimeType) &&
    typeof image.bytes === 'number' &&
    typeof image.width === 'number' &&
    typeof image.height === 'number' &&
    Number.isFinite(image.bytes) &&
    image.bytes > 0 &&
    Number.isFinite(image.width) &&
    image.width > 0 &&
    Number.isFinite(image.height) &&
    image.height > 0
  );
}

export function saveImageDraft(key: string, images: MessageImage[]): void {
  memory.set(key, images);
  try {
    if (images.length === 0) localStorage.removeItem(prefix + key);
    else localStorage.setItem(prefix + key, JSON.stringify(images));
  } catch {
    // 存储受限时本页内仍用 memory 恢复。
  }
  for (const listener of listeners.get(key) ?? []) listener(images);
}

export function removeSentImages(key: string, sent: ReadonlySet<string>): void {
  saveImageDraft(
    key,
    loadImageDraft(key).filter((image) => !sent.has(image.id)),
  );
}

export function subscribeImageDraft(
  key: string,
  listener: (images: MessageImage[]) => void,
): () => void {
  const group = listeners.get(key) ?? new Set();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (group.size === 0) listeners.delete(key);
  };
}
