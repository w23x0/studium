import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MAX_MESSAGE_IMAGES, type MessageImage } from '../../../shared/protocol-images.ts';
import {
  loadImageDraft,
  removeSentImages,
  saveImageDraft,
  subscribeImageDraft,
} from './image-draft.ts';
import { validateImages, type ImageAttachmentApi } from './image-attachments.tsx';

export function useImageDraft(
  key: string | undefined,
  api: ImageAttachmentApi | undefined,
  onError: (message: string) => void,
) {
  const [images, setImages] = useState<MessageImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const current = useRef<MessageImage[]>([]);
  const busy = useRef(false);
  const mounted = useRef(true);
  const error = useRef(onError);
  error.current = onError;
  const enabled = api !== undefined;
  const show = (next: MessageImage[]) => {
    current.current = next;
    if (mounted.current) setImages(next);
  };
  useLayoutEffect(() => {
    show(enabled && key !== undefined ? loadImageDraft(key) : []);
    if (enabled && key !== undefined) return subscribeImageDraft(key, show);
  }, [key, enabled]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const latest = () => (key !== undefined ? loadImageDraft(key) : current.current);
  const save = (next: MessageImage[]) => {
    if (key !== undefined) saveImageDraft(key, next);
    else show(next);
  };
  const add = async (files: File[]) => {
    if (api === undefined) return;
    if (busy.current) {
      error.current('正在上传图片，请稍候再添加。');
      return;
    }
    try {
      validateImages(files, latest().length);
      busy.current = true;
      setUploading(true);
      const added = await api.upload(files);
      const previous = latest();
      if (previous.length + added.length > MAX_MESSAGE_IMAGES)
        throw new Error('这条消息已附满 4 张图片，原来的图片已保留，请先移除一些。');
      save([...previous, ...added]);
    } catch (cause) {
      if (mounted.current) error.current(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busy.current = false;
      if (mounted.current) setUploading(false);
    }
  };
  const sent = (ids: ReadonlySet<string>) => {
    if (key !== undefined) removeSentImages(key, ids);
    else show(current.current.filter((image) => !ids.has(image.id)));
  };
  return {
    images,
    uploading,
    add,
    sent,
    isUploading: () => busy.current,
    remove: (id: string) => save(latest().filter((image) => image.id !== id)),
  };
}
