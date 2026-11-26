// 输入框（样子照 T3 Code 的输入卡片：玻璃底、圆角 16px，下面一排是附件、模型、上下文大小、停止与发送）：打字；学习页选中页面上的一段，就在光标处多一个引用块，和文字排在一起，只显示开头（11-06）。
// 主对话能把文件拖进来上传。
// 手机上照 T3 Code 手机 App：空着或只有一行时是一颗胶囊（+ · 输入 · 模型 · 发送排成一行），字一折行就展开成卡片（输入在上、按钮一排在下），清空后收回。
// 输入那一格始终是同一个元素（草稿直接写在它里面），换样子只改排法，不重新挂载。
import {
  ArrowUpIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  PaperclipIcon,
  PlusIcon,
  SquareIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { collectDroppedFiles, pickedFiles, type PickedFile } from '@/files';
import { cn } from '@/lib/utils';
import { W } from '@/wording';
import { useNarrow } from '@/layout';
import { WT } from '@/wording-tools';
import type { MessageQuote } from '../../../shared/records.ts';
import {
  clearSentDraft,
  draftMessage,
  loadDraft,
  quoteChip,
  readDraft,
  restoreDraft,
  sameQuote,
  saveDraft,
  subscribeDraft,
  type DraftPart,
} from './composer-draft.ts';
import { ImageAttachments, type ImageAttachmentApi } from './image-attachments.tsx';
import { useImageDraft } from './use-image-draft.ts';

export type SendInput = (text: string, quotes: MessageQuote[], images?: string[]) => Promise<void>;

/** 学习页往输入框里放引用块用。 */
export interface ComposerHandle {
  addQuote: (quote: MessageQuote) => void;
  focus: () => void;
}

const coarse = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function InputComposer(props: {
  placeholder: string;
  onSend: SendInput;
  /** 每个对话各存一份未发送草稿；不给时只在当前输入框内保留。 */
  draftKey?: string;
  /** 模型在生成时同时提供停止与发送，打字不会藏掉停止。 */
  running?: boolean;
  onStop?: () => Promise<void>;
  /** 拖进文件时（只有主对话给）：不进输入，交给项目的上传；回给学习者看的：一句话，或上传结果那一条（可点改，W11 §2）。 */
  onOtherFiles?: (files: PickedFile[]) => Promise<ReactNode>;
  /** 学习对话直接附图，与上传到项目资料分别接线。 */
  images?: ImageAttachmentApi;
  /** 学习页：放引用块的入口。 */
  handle?: Ref<ComposerHandle>;
  /** 发送前先调一次（学习页：把还选着的那段收进来）。 */
  beforeSend?: () => void;
  /** 这个对话现在的上下文大小（最新一条 context_used，W14 §2）；还没回过话不给。 */
  contextTokens?: number;
  modelControls?: ReactNode;
  /** 手机键盘占用空间时，保留输入与发送，次要设置在退出输入后恢复。 */
  compact?: boolean;
}) {
  const [typed, setTyped] = useState(false);
  const [empty, setEmpty] = useState(true);
  const [notice, setNotice] = useState<ReactNode>(undefined);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [imagesExpanded, setImagesExpanded] = useState(false);
  const narrow = useNarrow();
  /** 手机：字折行了（或有引用块）就展开成卡片，清空才收回（不在临界宽度来回跳）。 */
  const [wrapped, setWrapped] = useState(false);
  const attachments = useImageDraft(props.draftKey, props.images, (message) => setNotice(message));
  const area = useRef<HTMLDivElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const quotes = useRef(new Map<string, MessageQuote>());
  const nextQuote = useRef(0);
  const owner = useRef(Symbol('composer'));
  const busy = useRef(false);
  const uploadBusy = useRef(false);
  const mounted = useRef(true);
  /** 光标最后在输入框里的位置：选中页面文字时焦点在外面，引用块放回这里。 */
  const caret = useRef<Range | undefined>(undefined);

  const measure = useCallback(() => {
    const el = area.current;
    if (el === null) return;
    if (el.childNodes.length === 0) setWrapped(false);
    else if (el.scrollHeight > 36 || el.querySelector('[data-quote]') !== null) setWrapped(true);
  }, []);
  const sync = useCallback(() => {
    const el = area.current;
    if (el === null) return;
    let parts = readDraft(el, quotes.current);
    const now = draftMessage(parts);
    // 全删光时浏览器常留一个 <br>：清掉才显示占位字
    if (now.typed === '' && now.quotes.length === 0 && el.textContent.trim() === '') {
      el.replaceChildren();
      parts = [];
    }
    setTyped(now.typed !== '');
    setEmpty(el.childNodes.length === 0);
    measure();
    if (props.draftKey !== undefined) saveDraft(props.draftKey, parts, owner.current);
  }, [props.draftKey, measure]);

  useLayoutEffect(() => {
    const el = area.current;
    if (el === null) return;
    const restore = (parts: DraftPart[], by?: symbol) => {
      if (by === owner.current) return;
      nextQuote.current = restoreDraft(el, parts, quotes.current);
      caret.current = undefined;
      setTyped(draftMessage(parts).typed !== '');
      setEmpty(parts.length === 0);
      measure();
    };
    restore(props.draftKey !== undefined ? loadDraft(props.draftKey) : []);
    if (props.draftKey !== undefined) return subscribeDraft(props.draftKey, restore);
  }, [props.draftKey, measure]);

  useEffect(() => {
    mounted.current = true;
    // 触屏打开讨论串先阅读，不主动弹出键盘。
    if (!coarse()) area.current?.focus();
    const remember = () => {
      const el = area.current;
      const sel = window.getSelection();
      if (el === null || sel === null || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (el.contains(range.startContainer)) caret.current = range.cloneRange();
    };
    document.addEventListener('selectionchange', remember);
    return () => {
      mounted.current = false;
      document.removeEventListener('selectionchange', remember);
    };
  }, []);

  useImperativeHandle(
    props.handle,
    () => ({
      focus: () => area.current?.focus(),
      addQuote: (quote) => {
        const el = area.current;
        if (el === null) return;
        // 重复选的不再多放一块；已经删掉的块不算
        const shown = draftMessage(readDraft(el, quotes.current)).quotes;
        if (shown.some((q) => sameQuote(q, quote))) return;
        const key = String(nextQuote.current++);
        quotes.current.set(key, quote);
        const chip = quoteChip(key, quote);
        const space = document.createTextNode(' ');
        const range = caret.current;
        if (range !== undefined && el.contains(range.startContainer)) {
          range.deleteContents();
          range.insertNode(space);
          range.insertNode(chip);
        } else {
          el.append(chip, space);
        }
        // 光标放到引用块后面，接着打字
        el.focus();
        const after = document.createRange();
        after.setStartAfter(space);
        after.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(after);
        sync();
      },
    }),
    [sync],
  );

  const canSend = !sending && !attachments.uploading && (typed || attachments.images.length > 0);

  const send = async () => {
    props.beforeSend?.();
    const el = area.current;
    if (el === null || busy.current || attachments.isUploading()) return;
    const parts = readDraft(el, quotes.current);
    const now = draftMessage(parts);
    const imageIds = attachments.images.map((image) => image.id);
    if (now.typed === '' && imageIds.length === 0) return;
    const sent = JSON.stringify(parts);
    const key = props.draftKey;
    busy.current = true;
    setSending(true);
    try {
      await props.onSend(now.text, now.quotes, imageIds.length > 0 ? imageIds : undefined);
      attachments.sent(new Set(imageIds));
      if (key !== undefined) clearSentDraft(key, sent);
      else if (mounted.current && JSON.stringify(readDraft(el, quotes.current)) === sent) {
        el.replaceChildren();
        quotes.current.clear();
        caret.current = undefined;
        sync();
      }
      if (mounted.current) setNotice(undefined);
    } catch (err) {
      if (mounted.current) setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      if (mounted.current) setSending(false);
    }
  };

  const upload = props.onOtherFiles;
  const receiveFiles = (files: PickedFile[]) => {
    if (props.images !== undefined) void attachments.add(files.map(({ file }) => file));
    else if (upload !== undefined) void addFiles(() => files);
    else setNotice('这里暂时不能附文件。');
  };
  const addFiles = async (collect: () => Promise<PickedFile[]> | PickedFile[]) => {
    if (upload === undefined) return;
    if (uploadBusy.current) {
      setNotice('正在上传，请稍候再添加文件。');
      return;
    }
    uploadBusy.current = true;
    setUploading(true);
    setNotice(<span className="text-muted-foreground">正在读取文件…</span>);
    try {
      const files = await collect();
      if (files.length === 0) throw new Error('没有读到文件，请选择文件或含文件的文件夹。');
      if (mounted.current)
        setNotice(<span className="text-muted-foreground">{W.filesUploading(files.length)}</span>);
      const result = await upload(files);
      if (mounted.current) setNotice(result);
    } catch (err) {
      if (mounted.current) setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      uploadBusy.current = false;
      if (mounted.current) setUploading(false);
    }
  };

  // 手机上的胶囊样子：空着或一行字、没有附图与提示时
  const pill =
    narrow && !wrapped && attachments.images.length === 0 && notice === undefined && !dragging;
  const roundSize = pill ? 'size-[2.375rem]' : narrow ? 'size-9' : 'size-8';

  const stopButton = props.running === true && props.onStop !== undefined && (
    <TooltipIconButton
      tooltip={WT.stop}
      side="top"
      variant="outline"
      size="icon"
      className={cn(roundSize, 'shrink-0 rounded-full')}
      aria-label={WT.stop}
      data-testid="stop"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        void props
          .onStop?.()
          .catch((e: unknown) => {
            if (mounted.current) setNotice(e instanceof Error ? e.message : String(e));
          })
          .finally(() => {
            if (mounted.current) setStopping(false);
          });
      }}
    >
      <SquareIcon className="size-3 fill-current" />
    </TooltipIconButton>
  );
  const sendButton = (
    <TooltipIconButton
      tooltip={W.send}
      side="top"
      variant="default"
      size="icon"
      className={cn(roundSize, 'shrink-0 rounded-full')}
      aria-label={W.send}
      data-testid="send"
      disabled={!canSend}
      onClick={() => void send()}
    >
      {sending ? (
        <LoaderCircleIcon className="size-4 animate-spin" />
      ) : (
        <ArrowUpIcon className="size-4" />
      )}
    </TooltipIconButton>
  );

  return (
    <div
      className="relative flex w-full flex-col"
      {...(upload !== undefined || props.images !== undefined
        ? {
            onDragOver: (e: React.DragEvent) => {
              if (![...e.dataTransfer.types].includes('Files')) return;
              e.preventDefault();
              setDragging(true);
            },
            onDragLeave: (e: React.DragEvent) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
            },
            onDrop: (e: React.DragEvent) => {
              if (![...e.dataTransfer.types].includes('Files')) return;
              e.preventDefault();
              setDragging(false);
              if (props.images !== undefined) {
                // 图片输入不把文件夹或其他文件悄悄导入资料库。
                void attachments.add(Array.from(e.dataTransfer.files));
              } else void addFiles(() => collectDroppedFiles(e.dataTransfer));
            },
          }
        : {})}
    >
      <div
        data-composer-main
        data-pill={pill ? '' : undefined}
        className={cn(
          'composer-surface flex w-full cursor-text flex-col transition-shadow',
          narrow && 'rounded-[1.5rem]',
          dragging && 'ring-primary ring-2 ring-dashed',
        )}
        onClick={(e) => {
          // 点卡片空白处也把光标放进输入
          if (e.target === e.currentTarget) area.current?.focus();
        }}
      >
        {props.images !== undefined && attachments.images.length > 0 && (
          <div className="px-2.5 pt-2.5">
            <ImageAttachments
              part="previews"
              images={attachments.images}
              busy={attachments.uploading}
              api={props.images}
              onFiles={(files) => {
                void attachments.add(files);
              }}
              onRemove={attachments.remove}
              compact={props.compact === true}
              expanded={imagesExpanded}
              onExpandedChange={setImagesExpanded}
            />
          </div>
        )}
        {(dragging || notice !== undefined) && (
          <div className="flex flex-col gap-1 px-3.5 pt-2.5">
            {dragging && <p className="text-primary text-sm">{W.dropHere}</p>}
            {notice !== undefined &&
              (typeof notice !== 'string' ? (
                <div className="text-xs">{notice}</div>
              ) : (
                <p className="text-destructive-foreground text-xs">{notice}</p>
              ))}
          </div>
        )}
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-x-1',
            pill ? 'flex-nowrap gap-x-0.5 p-1.5' : 'px-2 pb-2',
          )}
        >
          <div
            className={cn(
              'relative min-w-0',
              pill ? 'flex-1 px-1.5 py-[0.4375rem]' : 'order-first basis-full px-1.5 pt-3 pb-2',
            )}
          >
            {empty && (
              <span
                className={cn(
                  'text-muted-foreground/70 pointer-events-none absolute inset-x-1.5 truncate text-[0.9375rem] leading-6 pointer-coarse:text-base',
                  pill ? 'top-[0.4375rem]' : 'top-3',
                )}
              >
                {props.placeholder}
              </span>
            )}
            <div
              ref={area}
              role="textbox"
              aria-multiline="true"
              aria-label="输入"
              tabIndex={0}
              contentEditable
              suppressContentEditableWarning
              data-testid="composer-input"
              className={cn(
                'min-h-6 w-full overflow-y-auto overscroll-contain text-[0.9375rem] leading-6 break-words whitespace-pre-wrap outline-none pointer-coarse:text-base',
                props.compact ? 'max-h-16' : narrow ? 'max-h-36' : 'max-h-28 md:max-h-52',
              )}
              onInput={sync}
              onClick={(e) => {
                const button = (e.target as Element).closest('[data-quote-remove]');
                if (button === null) return;
                button.closest('[data-quote]')?.remove();
                sync();
                area.current?.focus();
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (e.shiftKey || coarse()) {
                  // 换行要保住光标与撤销，contentEditable 目前只有这条路
                  // eslint-disable-next-line @typescript-eslint/no-deprecated
                  document.execCommand('insertLineBreak');
                  sync();
                  return;
                }
                void send();
              }}
              onPaste={(e) => {
                // 文字与附件分别接住；粘贴文件时不丢掉同一次粘贴中的文字。
                e.preventDefault();
                const text = e.clipboardData.getData('text/plain');
                if (text !== '') {
                  // eslint-disable-next-line @typescript-eslint/no-deprecated
                  document.execCommand('insertText', false, text);
                  sync();
                }
                const files = pickedFiles(e.clipboardData.files);
                if (files.length > 0) receiveFiles(files);
              }}
            />
          </div>
          {props.images !== undefined && (
            <div className={cn('flex shrink-0 items-center', pill && '-order-1')}>
              <ImageAttachments
                part="controls"
                images={attachments.images}
                busy={attachments.uploading}
                api={props.images}
                onFiles={(files) => {
                  void attachments.add(files);
                }}
                onRemove={attachments.remove}
                compact={props.compact === true}
                expanded={imagesExpanded}
                onExpandedChange={setImagesExpanded}
                single={narrow}
              />
            </div>
          )}
          {upload !== undefined && (
            <div className={cn('flex shrink-0 items-center', pill && '-order-1')}>
              <input
                ref={filePicker}
                type="file"
                multiple
                className="hidden"
                aria-label="选择文件"
                onChange={(e) => {
                  const files = pickedFiles(e.currentTarget.files ?? []);
                  e.currentTarget.value = '';
                  if (files.length > 0) void addFiles(() => files);
                }}
              />
              <input
                ref={(el) => {
                  folderPicker.current = el;
                  el?.setAttribute('webkitdirectory', '');
                }}
                type="file"
                multiple
                className="hidden"
                aria-label="选择文件夹"
                onChange={(e) => {
                  const files = pickedFiles(e.currentTarget.files ?? []);
                  e.currentTarget.value = '';
                  if (files.length > 0) void addFiles(() => files);
                }}
              />
              <TooltipIconButton
                tooltip="选文件（放进项目资料）"
                side="top"
                disabled={uploading}
                onClick={() => filePicker.current?.click()}
              >
                {narrow ? <PlusIcon /> : <PaperclipIcon />}
              </TooltipIconButton>
              {/* 手机浏览器选不了文件夹 */}
              {!narrow && (
                <TooltipIconButton
                  tooltip="选文件夹（放进项目资料）"
                  side="top"
                  disabled={uploading}
                  onClick={() => folderPicker.current?.click()}
                >
                  <FolderOpenIcon />
                </TooltipIconButton>
              )}
            </div>
          )}
          <div
            className={cn(
              pill ? 'shrink-0 **:data-model-label:hidden' : 'min-w-0 flex-1',
              props.compact && 'hidden',
            )}
          >
            {props.modelControls}
          </div>
          {props.compact === true && !pill && <div className="flex-1" />}
          {props.contextTokens !== undefined && !props.compact && (
            <span
              data-testid="context-size"
              className="text-muted-foreground hidden shrink-0 px-1 text-xs tabular-nums sm:inline"
            >
              {W.usage.context(props.contextTokens)}
            </span>
          )}
          {stopButton}
          {sendButton}
        </div>
      </div>
    </div>
  );
}
