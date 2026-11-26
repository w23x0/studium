import { CameraIcon, ImagePlusIcon, LoaderCircleIcon, PlusIcon, XIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { cn } from '@/lib/utils';
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_IMAGES,
  type MessageImage,
} from '../../../shared/protocol-images.ts';

export interface ImageAttachmentApi {
  upload: (files: File[]) => Promise<MessageImage[]>;
  url: (id: string) => string;
}

export function validateImages(files: File[], already: number): void {
  if (files.length === 0) throw new Error('没有读到图片，请重新选择。');
  if (already + files.length > MAX_MESSAGE_IMAGES)
    throw new Error(`一条消息最多附 ${MAX_MESSAGE_IMAGES} 张图片，请先移除一些。`);
  for (const file of files) {
    const recognized =
      IMAGE_TYPES.some((type) => type === file.type) ||
      (file.type === '' && /\.(png|jpe?g|gif|webp)$/i.test(file.name));
    if (!recognized)
      throw new Error(`「${file.name}」格式不支持，请用 JPEG、PNG、GIF 或 WebP 图片。`);
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`「${file.name}」超过 5 MB，请缩小后再上传。`);
    if (file.size === 0) throw new Error(`「${file.name}」是空文件，请重新选择。`);
  }
}

export function ImageAttachments(props: {
  images: MessageImage[];
  busy: boolean;
  api: ImageAttachmentApi;
  onFiles: (files: File[]) => void;
  onRemove: (id: string) => void;
  compact?: boolean;
  /** 只画预览（输入卡片顶上）或只画按钮（卡片底下那排）；不给两样都画。 */
  part?: 'previews' | 'controls';
  /** 紧凑时预览收没收起：预览与按钮分开画时由外面同一份状态管。 */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** 手机版单行输入框：只留一颗“+”（iOS 的选图面板里本来就有拍照），不另摆拍照按钮。 */
  single?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [ownExpanded, setOwnExpanded] = useState(false);
  const expanded = props.expanded ?? ownExpanded;
  const setExpanded = props.onExpandedChange ?? setOwnExpanded;
  const full = props.images.length >= MAX_MESSAGE_IMAGES;
  const button =
    'text-muted-foreground hover:bg-accent flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs disabled:opacity-50';
  const part = props.part ?? 'all';
  return (
    <div
      className={cn('flex gap-2', part === 'controls' ? 'items-center' : 'flex-col')}
      data-testid={part === 'controls' ? 'image-controls' : 'image-attachments'}
    >
      {part !== 'controls' && props.images.length > 0 && (!props.compact || expanded) && (
        <div
          className="flex gap-2 overflow-x-auto overscroll-x-contain px-1 pt-1 pb-1"
          data-testid="image-previews"
        >
          {props.images.map((image) => (
            <div
              key={image.id}
              className="bg-background/70 relative flex w-18 shrink-0 flex-col rounded-xl border p-1 md:w-24"
            >
              <a
                href={props.api.url(image.id)}
                target="_blank"
                rel="noreferrer"
                title={`查看 ${image.name}`}
              >
                <img
                  src={props.api.url(image.id)}
                  alt={image.name}
                  className="h-12 w-full rounded object-contain md:h-20"
                />
              </a>
              <span className="truncate px-1 text-[0.65rem]" title={image.name}>
                {image.name}
              </span>
              <button
                type="button"
                aria-label={`移除 ${image.name}`}
                className="bg-popover text-muted-foreground hover:text-foreground absolute -end-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border shadow-sm"
                onClick={() => props.onRemove(image.id)}
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      {part !== 'previews' && (
        <div className="flex items-center gap-0.5">
          <input
            ref={picker}
            type="file"
            accept={IMAGE_TYPES.join(',')}
            multiple
            className="hidden"
            aria-label="选择图片"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              if (files.length > 0) props.onFiles(files);
            }}
          />
          <input
            ref={camera}
            type="file"
            accept={IMAGE_TYPES.join(',')}
            capture="environment"
            className="hidden"
            aria-label="拍照"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              if (files.length > 0) props.onFiles(files);
            }}
          />
          <TooltipIconButton
            tooltip="附图片（最多 4 张，每张 5 MB）"
            side="top"
            disabled={props.busy || full}
            onClick={() => picker.current?.click()}
          >
            {props.single === true ? <PlusIcon /> : <ImagePlusIcon />}
          </TooltipIconButton>
          <TooltipIconButton
            tooltip="拍照"
            side="top"
            className={cn('pointer-fine:hidden', props.single === true && 'hidden')}
            disabled={props.busy || full}
            onClick={() => camera.current?.click()}
          >
            <CameraIcon />
          </TooltipIconButton>
          {props.compact && props.images.length > 0 && (
            <button
              type="button"
              className={button}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {props.images.length} 张图片 · {expanded ? '收起' : '查看'}
            </button>
          )}
          {props.busy && (
            <span className="text-muted-foreground flex items-center gap-1 px-1 text-xs">
              <LoaderCircleIcon className="size-3.5 animate-spin" />
              正在上传…
            </span>
          )}
        </div>
      )}
    </div>
  );
}
