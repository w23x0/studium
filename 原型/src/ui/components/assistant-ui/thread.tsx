// 单栏时间线对话容器（深入 1–4 统一版式）：
// 正文一栏居中（46rem），学习者的话靠右，模型回复直接渲染 Markdown + KaTeX + 内联 Mermaid + 冻结定量图快照；
// 过程折叠条附于回复上方；每条消息悬停提供“拆新串 (spawn)”与“从此处分叉 (fork)”；持久说明更新带行内预览与一键撤销。
import { MarkdownText } from '@/components/assistant-ui/markdown-text';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { cn } from '@/lib/utils';
import {
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react';
import {
  ArrowDownIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CornerUpRightIcon,
  GitBranchIcon,
  LoaderIcon,
  MilestoneIcon,
  PencilIcon,
  QuoteIcon,
  RotateCcwIcon,
} from 'lucide-react';
import { CitationsProvider } from '@/components/sources/citation';
import { InputComposer, type ComposerHandle, type SendInput } from '@/components/input/composer';
import type { ImageAttachmentApi } from '@/components/input/image-attachments';
import { Modal } from '@/components/input/modal';
import { ProcessFold } from '@/components/learn/process-fold';
import { Button } from '@/components/ui/button';
import { messageImageUrl } from '@/api-images';
import type { PickedFile } from '@/files';
import { useOpenSession } from '@/open-session';
import { W } from '@/wording';
import { WT } from '@/wording-tools';
import type { MessageImage } from '../../../shared/protocol-images.ts';
import type { MessageQuote } from '../../../shared/records.ts';
import type { ThreadGroup } from '../../../shared/threads.ts';
import { localMinute } from '../../../shared/time.ts';
import type { InstructionsChangeCard } from '../../thread-model.ts';
import type { ProcessGroup } from '../../process-model.ts';
import { useEffect, useRef, useState, type FC, type ReactNode, type Ref } from 'react';
import { readScrollPosition, saveScrollPosition } from '../../hooks/scroll-position.ts';

export interface MessageMeta {
  line?: number;
  sessionId?: string;
  inherited?: true;
  at?: string;
  edited?: true;
  reaction?: string;
  editable?: true;
  quotes?: MessageQuote[];
  images?: MessageImage[];
  process?: ProcessGroup;
  thinking?: string;
  card?: { sessionId: string; title: string; group?: ThreadGroup };
  instructionsCard?: InstructionsChangeCard;
  routeNote?: string;
  forkDivider?: { parentSessionId: string; parentTitle: string; line: number };
  activity?: string;
}

export interface LineageActionTarget {
  sessionId: string;
  line: number;
  excerpt?: string;
}

const Stamp: FC<{ at?: string; edited?: true; line?: number; inherited?: true }> = ({
  at,
  edited,
  line,
  inherited,
}) =>
  at === undefined ? null : (
    <span
      data-testid="message-time"
      className="text-muted-foreground pointer-coarse:opacity-100 text-xs tabular-nums opacity-0 transition-opacity duration-200 group-hover/message:opacity-100"
    >
      {line !== undefined && line > 0
        ? `${inherited === true ? '母串 ' : ''}L${String(line)} · `
        : ''}
      {localMinute(at)}
      {edited === true ? ` · ${WT.edited}` : ''}
    </span>
  );

function useMeta(): MessageMeta {
  return useAuiState((s) => s.message.metadata.custom as MessageMeta);
}

export const Thread: FC<{
  draftKey?: string;
  connectionStatus?: ReactNode;
  banner?: ReactNode;
  welcome?: string;
  header?: ReactNode;
  placeholder?: string;
  readOnly?: boolean;
  running?: boolean;
  onStop?: () => Promise<void>;
  onEditLast?: (text: string) => Promise<void>;
  onSend?: SendInput;
  images?: ImageAttachmentApi;
  composerHandle?: Ref<ComposerHandle>;
  onFiles?: (files: PickedFile[]) => Promise<ReactNode>;
  onSpawn?: (target: LineageActionTarget) => void;
  onFork?: (target: LineageActionTarget) => void;
  onUndoInstructions?: (line: number) => Promise<void>;
  contextTokens?: number | undefined;
  modelControls?: ReactNode;
}> = ({
  draftKey,
  connectionStatus,
  banner,
  welcome = '今天想推算或讨论什么？',
  header,
  placeholder = '回复…',
  readOnly = false,
  running = false,
  onStop,
  onEditLast,
  onSend,
  images,
  composerHandle,
  onFiles,
  onSpawn,
  onFork,
  onUndoInstructions,
  contextTokens,
  modelControls,
}) => {
  const isEmpty = useAuiState((s) => s.thread.messages.length === 0);
  const viewport = useStickToBottom(draftKey);
  const [selectionBar, setSelectionBar] = useState<
    { text: string; line?: number; sessionId?: string } | undefined
  >(undefined);

  useEffect(() => {
    if (readOnly && onSpawn === undefined) return;
    const onSelect = () => {
      const sel = window.getSelection();
      const el = viewport.current;
      if (sel === null || sel.isCollapsed || el === null || sel.rangeCount === 0) {
        setSelectionBar(undefined);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) {
        setSelectionBar(undefined);
        return;
      }
      const startEl =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      if (startEl === null || startEl.closest('[data-composer-main]') !== null) {
        setSelectionBar(undefined);
        return;
      }
      const selectedText = sel.toString().trim();
      if (selectedText.length < 2) {
        setSelectionBar(undefined);
        return;
      }
      const msgRoot = startEl.closest('[data-msg-line]');
      const lineAttr = msgRoot?.getAttribute('data-msg-line');
      const sidAttr = msgRoot?.getAttribute('data-msg-session');
      const parsedLine = lineAttr !== null && lineAttr !== undefined ? Number(lineAttr) : undefined;
      setSelectionBar({
        text: selectedText.slice(0, 800),
        ...(parsedLine !== undefined && parsedLine > 0 ? { line: parsedLine } : {}),
        ...(sidAttr !== null && sidAttr !== undefined && sidAttr !== ''
          ? { sessionId: sidAttr }
          : {}),
      });
    };
    document.addEventListener('selectionchange', onSelect);
    return () => document.removeEventListener('selectionchange', onSelect);
  }, [readOnly, onSpawn, viewport]);

  const composer =
    !readOnly && onSend !== undefined ? (
      <>
        {selectionBar !== undefined && (
          <div
            data-testid="selection-actions"
            className="bg-popover/95 mx-auto flex max-w-full items-center gap-1.5 self-center rounded-full border px-3 py-1 text-xs shadow-sm backdrop-blur-xs"
          >
            <span className="text-muted-foreground max-w-48 truncate">
              已选「{selectionBar.text}」
            </span>
            {composerHandle !== undefined &&
              composerHandle !== null &&
              typeof composerHandle === 'object' && (
                <button
                  type="button"
                  className="text-foreground hover:text-primary flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
                  onClick={() => {
                    composerHandle.current?.addQuote({
                      text: selectionBar.text,
                      ...(selectionBar.line !== undefined ? { line: selectionBar.line } : {}),
                    });
                    window.getSelection()?.removeAllRanges();
                    setSelectionBar(undefined);
                  }}
                >
                  <QuoteIcon className="size-3" />
                  引用追问
                </button>
              )}
            {onSpawn !== undefined &&
              selectionBar.line !== undefined &&
              selectionBar.sessionId !== undefined && (
                <button
                  type="button"
                  className="text-foreground hover:text-primary flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
                  onClick={() => {
                    onSpawn({
                      sessionId: selectionBar.sessionId ?? '',
                      line: selectionBar.line ?? 1,
                      excerpt: selectionBar.text,
                    });
                    window.getSelection()?.removeAllRanges();
                    setSelectionBar(undefined);
                  }}
                >
                  <CornerUpRightIcon className="size-3" />
                  就此拆新串
                </button>
              )}
          </div>
        )}
        {connectionStatus}
        <InputComposer
          {...(draftKey !== undefined ? { draftKey } : {})}
          {...(composerHandle !== undefined ? { handle: composerHandle } : {})}
          {...(images !== undefined ? { images } : {})}
          modelControls={modelControls}
          placeholder={placeholder}
          onSend={onSend}
          running={running}
          {...(onStop !== undefined ? { onStop } : {})}
          {...(onFiles !== undefined ? { onOtherFiles: onFiles } : {})}
          {...(contextTokens !== undefined ? { contextTokens } : {})}
        />
      </>
    ) : (
      connectionStatus
    );

  return (
    <ThreadPrimitive.Root className="aui-root bg-background @container flex h-full min-h-0 flex-col">
      {header}
      <ThreadPrimitive.Viewport
        ref={viewport}
        turnAnchor="bottom"
        autoScroll={false}
        className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
      >
        <div
          className={cn(
            'mx-auto flex w-full max-w-(--chat-content-max-width) flex-1 flex-col px-(--gutter)',
            isEmpty && !readOnly ? 'justify-center pb-[12vh]' : 'pt-4',
          )}
        >
          {banner !== undefined && <div className="mb-4">{banner}</div>}
          {isEmpty && !readOnly ? (
            <h2 className="text-foreground mb-6 text-center text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem]">
              {welcome}
            </h2>
          ) : (
            <div className="flex flex-col gap-y-5 pb-10">
              <ThreadPrimitive.Messages>
                {({ message }) =>
                  message.role === 'user' ? (
                    <UserMessage
                      onEditLast={readOnly ? undefined : onEditLast}
                      onSpawn={onSpawn}
                      onFork={onFork}
                    />
                  ) : message.role === 'system' ? (
                    <SystemMessage onUndoInstructions={onUndoInstructions} />
                  ) : (
                    <AssistantMessage onSpawn={onSpawn} onFork={onFork} />
                  )
                }
              </ThreadPrimitive.Messages>
            </div>
          )}
          <ThreadPrimitive.ViewportFooter
            className={cn(
              'flex flex-col gap-2',
              (!isEmpty || readOnly) &&
                'from-background via-background/95 sticky bottom-0 mt-auto bg-linear-to-t to-transparent pt-3 pb-[max(var(--safe-bottom),0.75rem)] sm:pb-4',
            )}
          >
            {!isEmpty && (
              <ThreadPrimitive.ScrollToBottom asChild>
                <TooltipIconButton
                  tooltip="回到底部"
                  variant="outline"
                  className="surface-glass absolute -top-10 z-10 size-8 self-center rounded-full shadow-sm disabled:invisible"
                >
                  <ArrowDownIcon />
                </TooltipIconButton>
              </ThreadPrimitive.ScrollToBottom>
            )}
            {composer}
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const LineageButtons: FC<{
  meta: MessageMeta;
  onSpawn: ((target: LineageActionTarget) => void) | undefined;
  onFork: ((target: LineageActionTarget) => void) | undefined;
}> = ({ meta, onSpawn, onFork }) => {
  if (
    meta.line === undefined ||
    meta.line <= 0 ||
    meta.sessionId === undefined ||
    (onSpawn === undefined && onFork === undefined)
  ) {
    return null;
  }
  const sid = meta.sessionId;
  const line = meta.line;
  return (
    <span className="pointer-coarse:opacity-100 flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover/message:opacity-100">
      {onSpawn !== undefined && (
        <button
          type="button"
          data-testid="spawn-thread-btn"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 rounded-sm text-xs"
          title="带此处双边切片另开一条干净讨论串"
          onClick={() => onSpawn({ sessionId: sid, line })}
        >
          <CornerUpRightIcon className="size-3" />
          拆新串
        </button>
      )}
      {onFork !== undefined && (
        <button
          type="button"
          data-testid="fork-thread-btn"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 rounded-sm text-xs"
          title="克隆截至此行的上下文，探索平行分支"
          onClick={() => onFork({ sessionId: sid, line })}
        >
          <GitBranchIcon className="size-3" />
          分叉
        </button>
      )}
    </span>
  );
};

const AssistantMessage: FC<{
  onSpawn: ((target: LineageActionTarget) => void) | undefined;
  onFork: ((target: LineageActionTarget) => void) | undefined;
}> = ({ onSpawn, onFork }) => {
  const meta = useMeta();
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const done = useAuiState((s) => s.message.status?.type !== 'running');
  return (
    <MessagePrimitive.Root
      data-role="assistant"
      data-msg-line={meta.line !== undefined && meta.line > 0 ? String(meta.line) : undefined}
      data-msg-session={meta.sessionId}
      className={cn(
        'group/message fade-in animate-in relative flex scroll-mt-16 flex-col gap-1.5 duration-150',
        meta.inherited === true && 'opacity-85',
      )}
    >
      {meta.process !== undefined && (
        <ProcessFold group={meta.process} live={!done} thinking={meta.thinking ?? ''} />
      )}
      <div
        data-testid="assistant-message"
        className="text-foreground/90 min-w-0 text-sm leading-relaxed wrap-break-word max-md:text-base max-md:leading-[1.4375]"
      >
        {text.trim() === '' && !done ? (
          <span
            data-testid="thinking"
            className="text-muted-foreground flex items-center gap-1.5 text-sm"
          >
            <LoaderIcon className="size-3.5 animate-spin" />
            {meta.activity ?? WT.writing}
          </span>
        ) : (
          <CitationsProvider text={text} done={done}>
            <MessagePrimitive.Parts>
              {({ part }) => (part.type === 'text' ? <MarkdownText /> : null)}
            </MessagePrimitive.Parts>
          </CitationsProvider>
        )}
        <MessagePrimitive.Error>
          <ErrorPrimitive.Root className="border-destructive/30 bg-destructive/8 text-destructive-foreground mt-2 rounded-lg border px-3 py-2 text-sm">
            <ErrorPrimitive.Message className="line-clamp-2" />
          </ErrorPrimitive.Root>
        </MessagePrimitive.Error>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Stamp
          {...(meta.at !== undefined ? { at: meta.at } : {})}
          {...(meta.edited ? { edited: meta.edited } : {})}
          {...(meta.line !== undefined ? { line: meta.line } : {})}
          {...(meta.inherited ? { inherited: meta.inherited } : {})}
        />
        {done && <LineageButtons meta={meta} onSpawn={onSpawn} onFork={onFork} />}
      </div>
    </MessagePrimitive.Root>
  );
};

const UserMessage: FC<{
  onEditLast: ((text: string) => Promise<void>) | undefined;
  onSpawn: ((target: LineageActionTarget) => void) | undefined;
  onFork: ((target: LineageActionTarget) => void) | undefined;
}> = ({ onEditLast, onSpawn, onFork }) => {
  const meta = useMeta();
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState<string | undefined>(undefined);
  const [zoomImage, setZoomImage] = useState<{ src: string; name: string } | undefined>(undefined);

  return (
    <MessagePrimitive.Root
      data-role="user"
      data-msg-line={meta.line !== undefined && meta.line > 0 ? String(meta.line) : undefined}
      data-msg-session={meta.sessionId}
      className={cn(
        'group/message fade-in animate-in flex scroll-mt-16 flex-col items-end gap-1.5 duration-150',
        meta.inherited === true && 'opacity-85',
      )}
    >
      {meta.quotes !== undefined && meta.quotes.length > 0 && (
        <div className="flex max-w-[82%] flex-col items-end gap-1">
          {meta.quotes.map((q, idx) => (
            <div
              key={idx}
              className="text-muted-foreground bg-muted/60 max-w-full truncate rounded-lg border px-2.5 py-1 text-xs"
            >
              {q.line !== undefined ? `L${String(q.line)}：` : '引用：'}
              {q.text}
            </div>
          ))}
        </div>
      )}
      {meta.images !== undefined && meta.images.length > 0 && meta.sessionId !== undefined && (
        <div className="flex max-w-[82%] flex-wrap justify-end gap-2">
          {meta.images.map((img) => {
            const src = messageImageUrl(meta.sessionId ?? '', img.id);
            return (
              <button
                key={img.id}
                type="button"
                onClick={() => setZoomImage({ src, name: img.name })}
                className="overflow-hidden rounded-xl border shadow-xs"
              >
                <img
                  src={src}
                  alt={img.name}
                  className="max-h-40 max-w-52 object-cover"
                  loading="lazy"
                />
              </button>
            );
          })}
        </div>
      )}
      {editing !== undefined ? (
        <div className="flex w-full max-w-[80%] flex-col gap-1.5" data-testid="edit-last">
          <textarea
            value={editing}
            rows={Math.min(8, Math.max(2, editing.split('\n').length))}
            className="composer-surface w-full px-3.5 py-2.5 text-sm leading-relaxed outline-none"
            onChange={(e) => setEditing(e.target.value)}
          />
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setEditing(undefined)}
            >
              {WT.editCancel}
            </button>
            <button
              type="button"
              disabled={busy || editing.trim() === ''}
              className="text-primary disabled:opacity-50"
              onClick={() => {
                if (onEditLast === undefined) return;
                setBusy(true);
                setEditError(undefined);
                onEditLast(editing)
                  .then(() => setEditing(undefined))
                  .catch((e: unknown) => {
                    setEditError(e instanceof Error ? e.message : String(e));
                  })
                  .finally(() => setBusy(false));
              }}
            >
              {WT.editSave}
            </button>
          </div>
          {editError !== undefined && (
            <p className="text-destructive-foreground text-xs">{editError}</p>
          )}
        </div>
      ) : (
        text.trim() !== '' && (
          <div
            data-testid="user-message"
            className="bg-message text-message-foreground relative max-w-[80%] min-w-0 rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word max-md:text-base max-md:leading-[1.4375]"
          >
            <MessagePrimitive.Parts />
            {meta.reaction !== undefined && (
              <span
                data-testid="reaction"
                className="bg-popover absolute -bottom-3 start-2 rounded-full border px-1.5 text-sm shadow-xs"
              >
                {meta.reaction}
              </span>
            )}
          </div>
        )
      )}
      <div className="flex w-full max-w-[80%] flex-wrap items-center justify-end gap-2.5 pe-1">
        {meta.editable === true && onEditLast !== undefined && editing === undefined && (
          <button
            type="button"
            data-testid="edit-last-open"
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 rounded-sm text-xs"
            onClick={() => setEditing(text)}
          >
            <PencilIcon className="size-3" />
            {WT.edit}
          </button>
        )}
        <LineageButtons meta={meta} onSpawn={onSpawn} onFork={onFork} />
        <Stamp
          {...(meta.at !== undefined ? { at: meta.at } : {})}
          {...(meta.edited ? { edited: meta.edited } : {})}
          {...(meta.line !== undefined ? { line: meta.line } : {})}
          {...(meta.inherited ? { inherited: meta.inherited } : {})}
        />
      </div>
      {zoomImage !== undefined && (
        <Modal
          label={zoomImage.name}
          onClose={() => setZoomImage(undefined)}
          className="flex max-h-[92dvh] w-[min(72rem,96vw)] flex-col items-center gap-2 overflow-auto p-4"
        >
          <img
            src={zoomImage.src}
            alt={zoomImage.name}
            className="max-h-[82dvh] w-auto max-w-full rounded-lg object-contain"
          />
        </Modal>
      )}
    </MessagePrimitive.Root>
  );
};

const SystemMessage: FC<{
  onUndoInstructions: ((line: number) => Promise<void>) | undefined;
}> = ({ onUndoInstructions }) => {
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const { card, instructionsCard, routeNote, forkDivider } = useMeta();
  const open = useOpenSession();
  const [undoBusy, setUndoBusy] = useState(false);

  if (forkDivider !== undefined) {
    return (
      <MessagePrimitive.Root data-role="system">
        <div
          data-testid="fork-divider"
          className="text-muted-foreground my-2 flex items-center gap-3 text-xs"
        >
          <span className="bg-border h-px flex-1" />
          <button
            type="button"
            onClick={() => open(forkDivider.parentSessionId)}
            className="hover:text-foreground inline-flex items-center gap-1.5 rounded-full border px-3 py-1 transition-colors"
          >
            <GitBranchIcon className="size-3" />
            <span>
              以上继承自母串「{forkDivider.parentTitle}」截至 L{String(forkDivider.line)} ·
              点击查看原串
            </span>
          </button>
          <span className="bg-border h-px flex-1" />
        </div>
      </MessagePrimitive.Root>
    );
  }

  if (instructionsCard !== undefined) {
    const scopeLabel = instructionsCard.scope === 'global' ? '全局个人说明' : '本项目长期说明';
    return (
      <MessagePrimitive.Root data-role="system">
        <div
          data-testid="instructions-updated-card"
          className="bg-card/60 flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-foreground font-medium">
              已更新{scopeLabel}（第 {String(instructionsCard.rev)} 版）
              {instructionsCard.undone && (
                <span className="text-muted-foreground ms-2 font-normal">· 已撤销</span>
              )}
            </span>
            {!instructionsCard.undone && onUndoInstructions !== undefined && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                disabled={undoBusy}
                onClick={() => {
                  setUndoBusy(true);
                  void onUndoInstructions(instructionsCard.line).finally(() => setUndoBusy(false));
                }}
              >
                <RotateCcwIcon className="size-3" />
                撤销此次修改
              </Button>
            )}
          </div>
          <details className="text-muted-foreground">
            <summary className="cursor-pointer select-none">查看修改前后全文</summary>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[0.7rem] font-medium">改前</span>
                <pre className="bg-background max-h-40 overflow-y-auto rounded-lg border p-2.5 whitespace-pre-wrap break-words">
                  {instructionsCard.prevText || '（空）'}
                </pre>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[0.7rem] font-medium">改后</span>
                <pre className="bg-background text-foreground max-h-40 overflow-y-auto rounded-lg border p-2.5 whitespace-pre-wrap break-words">
                  {instructionsCard.text || '（空）'}
                </pre>
              </div>
            </div>
          </details>
        </div>
      </MessagePrimitive.Root>
    );
  }

  if (routeNote !== undefined) {
    return (
      <MessagePrimitive.Root data-role="system">
        <div
          data-testid="route-note"
          className="text-muted-foreground flex items-center gap-2 py-0.5 text-xs"
        >
          <MilestoneIcon className="size-3.5 shrink-0 opacity-70" />
          <span className="truncate">路标 · {routeNote}</span>
        </div>
      </MessagePrimitive.Root>
    );
  }

  return (
    <MessagePrimitive.Root data-role="system">
      {card !== undefined ? (
        <button
          type="button"
          data-testid="thread-card"
          className="bg-card/60 hover:bg-accent/60 text-foreground flex w-full max-w-md items-center gap-3 rounded-xl border px-3 py-2.5 text-left shadow-xs transition-colors"
          onClick={() => open(card.sessionId)}
        >
          <span className="bg-background text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border shadow-xs">
            <BookOpenIcon className="size-4" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{card.title}</span>
            <span className="text-muted-foreground text-xs">
              讨论串
              {card.group !== undefined && (
                <span data-testid="thread-card-status"> · {W.threads[card.group]}</span>
              )}
            </span>
          </span>
          <ArrowRightIcon className="text-muted-foreground size-4 shrink-0" />
        </button>
      ) : (
        <div className="text-muted-foreground flex items-center gap-3 text-xs">
          <span className="bg-border h-px flex-1" />
          <span className="shrink-0">{text}</span>
          <span className="bg-border h-px flex-1" />
        </div>
      )}
    </MessagePrimitive.Root>
  );
};

function useStickToBottom(sessionId?: string) {
  const ref = useRef<HTMLDivElement>(null);
  const count = useAuiState((s) => s.thread.messages.length);
  const lastRole = useAuiState((s) => s.thread.messages.at(-1)?.role);
  const lastLen = useAuiState((s) => {
    const m = s.thread.messages.at(-1);
    return m?.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0) ?? 0;
  });
  const saved = useRef(readScrollPosition(sessionId));
  const near = useRef(saved.current?.atBottom ?? true);
  const position = useRef(saved.current ?? { top: 0, atBottom: true });
  const restored = useRef(false);
  const prevCount = useRef(count);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (!restored.current) return;
      near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      position.current = { top: el.scrollTop, atBottom: near.current };
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => saveScrollPosition(sessionId, position.current), 150);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (timer !== undefined) clearTimeout(timer);
      if (restored.current) saveScrollPosition(sessionId, position.current);
    };
  }, [sessionId]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!restored.current) {
      if (count === 0) return;
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const top = saved.current?.atBottom === false ? saved.current.top : el.scrollHeight;
          el.scrollTo({ top, behavior: 'instant' });
          restored.current = true;
          prevCount.current = count;
          position.current = { top: el.scrollTop, atBottom: near.current };
        });
      });
      return () => cancelAnimationFrame(frame);
    }
    const grew = count > prevCount.current;
    prevCount.current = count;
    const mine = grew && lastRole === 'user';
    if (mine || near.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: mine ? 'smooth' : 'auto' });
    }
  }, [count, lastRole, lastLen]);
  return ref;
}
