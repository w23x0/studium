// 由 assistant-ui 模板 0.0.121（MIT）的 thread.aui.tsx 删减而来；版式照 T3 Code 的对话时间线：
// 正文一栏居中（46rem），学习者的话靠右放在浅灰气泡里，模型的话不加底色直接排；时间与“改这句”悬停时出现。
// 输入框换成自己的（components/input/composer.tsx），浮在时间线底部；生成中途能停（W12 §4.4）；讨论串一张卡片带状态（§4.1）。
import { MarkdownText } from '@/components/assistant-ui/markdown-text';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { cn } from '@/lib/utils';
import {
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react';
import { ArrowDownIcon, ArrowRightIcon, BookOpenIcon, LoaderIcon, PencilIcon } from 'lucide-react';
import { CitationsProvider } from '@/components/sources/citation';
import { InputComposer, type SendInput } from '@/components/input/composer';
import type { PickedFile } from '@/files';
import { useOpenSession } from '@/open-session';
import { W } from '@/wording';
import { WT } from '@/wording-tools';
import type { ThreadGroup } from '../../../shared/threads.ts';
import { localMinute } from '../../../shared/time.ts';
import { useEffect, useRef, useState, type FC, type ReactNode } from 'react';
import { readScrollPosition, saveScrollPosition } from '../../hooks/scroll-position.ts';

/** 消息带的附加信息（由 App 的 convertMessage 放进 metadata.custom）。 */
interface MessageMeta {
  at?: string;
  edited?: true;
  reaction?: string;
  editable?: true;
  card?: { sessionId: string; title: string; group?: ThreadGroup };
  /** 正在写的那条：模型这会儿在做什么（W12 §4.5）。 */
  activity?: string;
}

/** 消息下面的时间：鼠标移上去才显示（W12 §4.2，触屏一直显示）；改过的标“改过”。 */
const Stamp: FC<{ at?: string; edited?: true }> = ({ at, edited }) =>
  at === undefined ? null : (
    <span
      data-testid="message-time"
      className="text-muted-foreground pointer-coarse:opacity-100 text-xs tabular-nums opacity-0 transition-opacity duration-200 group-hover/message:opacity-100"
    >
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
  welcome?: string;
  header?: ReactNode;
  placeholder?: string;
  /** 模型在生成：输入框换成停止键（W12 §4.4）。 */
  running?: boolean;
  onStop?: () => Promise<void>;
  /** 停下后改自己刚发的那句、重新生成。 */
  onEditLast?: (text: string) => Promise<void>;
  /** 发一条消息。 */
  onSend: SendInput;
  /** 拖进文件时（只有主对话给）：走项目的上传，回给学习者看的（上传结果那一条，可点改）。 */
  onFiles?: (files: PickedFile[]) => Promise<ReactNode>;
  /** 这个对话现在的上下文大小（W14 §2），输入框下方靠右显示。 */
  contextTokens?: number | undefined;
  modelControls?: ReactNode;
}> = ({
  draftKey,
  connectionStatus,
  welcome = '今天想学点什么？',
  header,
  placeholder = '回复…',
  running = false,
  onStop,
  onEditLast,
  onSend,
  onFiles,
  contextTokens,
  modelControls,
}) => {
  const isEmpty = useAuiState((s) => s.thread.messages.length === 0);
  const viewport = useStickToBottom(draftKey);
  const composer = (
    <>
      {connectionStatus}
      <InputComposer
        {...(draftKey !== undefined ? { draftKey } : {})}
        modelControls={modelControls}
        placeholder={placeholder}
        onSend={onSend}
        running={running}
        {...(onStop !== undefined ? { onStop } : {})}
        {...(onFiles !== undefined ? { onOtherFiles: onFiles } : {})}
        {...(contextTokens !== undefined ? { contextTokens } : {})}
      />
    </>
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
            isEmpty ? 'justify-center pb-[12vh]' : 'pt-4',
          )}
        >
          {/* 空对话时标题在上、输入框居中；有了消息输入框贴底。输入框始终在树里同一个位置，切换时不重新挂载 */}
          {isEmpty ? (
            <h2 className="text-foreground mb-6 text-center text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem]">
              {welcome}
            </h2>
          ) : (
            <div className="flex flex-col gap-y-5 pb-10">
              <ThreadPrimitive.Messages>
                {({ message }) =>
                  message.role === 'user' ? (
                    <UserMessage onEditLast={onEditLast} />
                  ) : message.role === 'system' ? (
                    <SystemMessage />
                  ) : (
                    <AssistantMessage />
                  )
                }
              </ThreadPrimitive.Messages>
            </div>
          )}
          <ThreadPrimitive.ViewportFooter
            className={cn(
              'flex flex-col gap-2',
              !isEmpty &&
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

const AssistantMessage: FC = () => {
  const meta = useMeta();
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const done = useAuiState((s) => s.message.status?.type !== 'running');
  return (
    <MessagePrimitive.Root
      data-role="assistant"
      className="group/message fade-in animate-in relative flex scroll-mt-16 flex-col gap-1.5 duration-150"
    >
      <div
        data-testid="assistant-message"
        className="text-foreground/90 min-w-0 text-sm leading-relaxed wrap-break-word max-md:text-base max-md:leading-[1.4375]"
      >
        {text.trim() === '' && !done ? (
          // 还没出字：一行“正在做什么”（程序从工具调用得出，W12 §4.5），没调工具时写“在写…”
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
      <Stamp
        {...(meta.at !== undefined ? { at: meta.at } : {})}
        {...(meta.edited ? { edited: meta.edited } : {})}
      />
    </MessagePrimitive.Root>
  );
};

const UserMessage: FC<{ onEditLast: ((text: string) => Promise<void>) | undefined }> = ({
  onEditLast,
}) => {
  const meta = useMeta();
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState<string | undefined>(undefined);
  return (
    <MessagePrimitive.Root
      data-role="user"
      className="group/message fade-in animate-in flex scroll-mt-16 flex-col items-end gap-1 duration-150"
    >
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
      )}
      <div className="flex w-full max-w-[80%] items-center justify-end gap-2 pe-1">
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
        <Stamp
          {...(meta.at !== undefined ? { at: meta.at } : {})}
          {...(meta.edited ? { edited: meta.edited } : {})}
        />
      </div>
    </MessagePrimitive.Root>
  );
};

/** 程序给的一句结果（停止了）或去别的对话的入口（讨论串卡片）：小字显示，不是谁说的话。 */
const SystemMessage: FC = () => {
  const text = useAuiState((s) =>
    s.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
  );
  const { card } = useMeta();
  const open = useOpenSession();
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

/**
 * 自己发了消息就滚到底；看历史时（离底部远）来了新内容不打扰。
 * assistant-ui 的自动滚动认“正在运行”，而我们不把运行状态告诉它（生成中途也能接着打字），所以这里补一手。
 */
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
      // 等消息与 Markdown 布局一帧再还原，避免数据刚回来时被空内容高度夹到顶部。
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
    // 新出现的一条是学习者自己发的：一定滚；否则只在本来就贴着底部时跟着走
    const mine = grew && lastRole === 'user';
    if (mine || near.current)
      el.scrollTo({ top: el.scrollHeight, behavior: mine ? 'smooth' : 'auto' });
  }, [count, lastRole, lastLen]);
  return ref;
}
