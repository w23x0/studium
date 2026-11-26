// 块页面的学习页（学习对话 §11）：学习者眼前只有一份页面，没有另外的对话栏。
// · 页面：跑在一个不同源、只给脚本的小窗里（底座见 src/page-runtime/）。页面是从正本重放出来的一棵块树
//   （src/shared/page-blocks.ts 的 pageState），连同改动标记（pageChanges）与正在写的块（pageDrafts，从流式的工具参数认出）
//   递给小窗；新生效的页面操作行随树一起递，小窗画好后交回显示结果（页面工具在等）。
// · 页面下方：这句话的处理状态、它这一轮最后在页面之外说的话、过程记录一行（点开看每一轮的思考概要与步骤）、没跑成的提示、输入框。
//   选中页面上的文字收进输入框（带块名与他当时看到的版本）。
// 小窗只建一次：树、标记、正在写的块、换浅色 / 深色都发消息给它，不换 key、不重载。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRightIcon, LoaderIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { InputComposer, type ComposerHandle } from '@/components/input/composer';
import { PlainMarkdown } from '@/components/assistant-ui/markdown-text';
import { ConnectionStatus } from '../input/connection-status.tsx';
import {
  lastLearnerLine,
  pageChanges,
  pageDrafts,
  pageFrameOut,
  pageState,
  pageView,
  type PageChanges,
  type PageDraft,
  type PageFrameIn,
  type PageView,
} from '../../../shared/page-blocks.ts';
import { isPageTool } from '../../hooks/use-session-stream.ts';
import type { MessageQuote, NumberedRecord } from '../../../shared/records.ts';
import { threadEnded } from '../../../shared/threads.ts';
import { latestContext } from '../../../shared/usage.ts';
import { api } from '../../api.ts';
import { messageImageUrl, uploadMessageImages } from '../../api-images.ts';
import { readScrollPosition, saveScrollPosition } from '../../hooks/scroll-position.ts';
import { useLearningViewport } from '../../hooks/use-learning-viewport.ts';
import { usePanel } from '../../panel.ts';
import { processGroups, processSummary } from '../../process-model.ts';
import { useDark } from '../../theme.ts';
import { useTextSize } from '../../text-size.ts';
import { lastEditable } from '../../thread-model.ts';
import { W } from '../../wording.ts';
import { WP } from '../../wording-page.ts';
import { WT } from '../../wording-tools.ts';
import { ConversationControls } from '../model/conversation-controls.tsx';
import { TopBar } from '../top-bar.tsx';
import { ProcessFold } from './process-fold.tsx';
import type { LearnPageProps, LearnStream } from './learn-page.tsx';

export function EnvPage(props: LearnPageProps & { stream: LearnStream }) {
  const { sessionId, onError } = props;
  const { records, running, tools } = props.stream;
  const ended = useMemo(() => threadEnded(records), [records]);
  const context = useMemo(() => latestContext(records), [records]);
  const state = useMemo(() => pageState(records), [records]);
  const changes = useMemo(() => pageChanges(records), [records]);
  const view = useMemo(() => pageView(state, changes.reply), [state, changes]);
  const pageCalls = useMemo(
    () => tools.filter((t) => isPageTool(t.name)).map((t) => ({ key: t.id, json: t.json })),
    [tools],
  );
  const drafts = useMemo(() => pageDrafts(state, pageCalls), [state, pageCalls]);
  const editable = useMemo(() => lastEditable(records, running), [records, running]);
  const failed = useMemo(() => failedSinceText(records), [records]);
  const composer = useRef<ComposerHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const compact = useLearningViewport(root);
  // 正在选着的那段：选完（松开）、点进输入框、发送前收进输入框（同旧学习页 11-06 的做法）
  const pending = useRef<MessageQuote | undefined>(undefined);
  const keepPending = useCallback(() => {
    const p = pending.current;
    if (p === undefined) return;
    pending.current = undefined;
    composer.current?.addQuote(p);
  }, []);

  return (
    <div
      ref={root}
      className="flex h-full min-h-0 flex-col"
      data-testid="learn-page"
      data-page="env"
    >
      <div className={cn('shrink-0 border-b', compact && 'hidden')}>
        <TopBar
          crumbs={[
            {
              label: props.projectTitle || W.projectHome,
              onClick: props.onProject,
              testId: 'crumb-project',
            },
            { label: props.title, testId: 'crumb-current' },
          ]}
          right={props.headerExtra}
        />
      </div>
      <PageFrame
        loopId={sessionId}
        records={records}
        loaded={props.stream.loaded}
        changes={changes}
        view={view}
        editable={editable}
        drafts={drafts}
        running={running}
        live={!ended}
        {...(props.reveal !== undefined ? { reveal: props.reveal } : {})}
        onSelect={(q) => {
          pending.current = q;
        }}
        onSelectEnd={keepPending}
        onError={onError}
      />
      <div className="max-h-[60%] shrink-0 overflow-y-auto overscroll-contain border-t">
        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 px-(--gutter) pt-2.5 pb-[max(var(--safe-bottom),0.75rem)] sm:pb-4">
          {!running && failed !== undefined && <FailureNotice notice={failed.notice} />}
          <InputStatus records={records} running={running} />
          <LastWords records={records} running={running} draft={props.stream.draft} />
          <ProcessStrip stream={props.stream} />
          <ConnectionStatus
            recovering={props.stream.recovering}
            waitingForContent={props.stream.waitingForContent}
            error={props.stream.recoveryError}
            onRetry={props.stream.reload}
          />
          <div data-testid="learn-composer">
            <InputComposer
              compact={compact}
              draftKey={sessionId}
              images={{
                upload: (files) => uploadMessageImages(sessionId, files),
                url: (id) => messageImageUrl(sessionId, id),
              }}
              modelControls={<ConversationControls key={sessionId} sessionId={sessionId} />}
              handle={composer}
              beforeSend={keepPending}
              placeholder={
                ended
                  ? WP.reopenPlaceholder
                  : running
                    ? '可以接着说（这一轮说完再交给它）…'
                    : '回复…（可先选中页面上的几段）'
              }
              running={running}
              onStop={async () => {
                await api.stop(sessionId);
              }}
              onSend={async (text, quotes, images) => {
                await api.send(sessionId, text, quotes, images);
              }}
              {...(context !== undefined ? { contextTokens: context } : {})}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function FailureNotice({ notice }: { notice: string | undefined }) {
  const compact = notice?.replace(/\s+/g, ' ').trim();
  if (compact === undefined || compact.length <= 120)
    return (
      <p
        className="border-destructive/30 bg-destructive/8 text-destructive-foreground rounded-lg border px-3 py-2 text-sm"
        data-testid="learn-failed"
      >
        {WP.failed(compact)}
      </p>
    );
  let excerpt = compact;
  const jsonStart = compact.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const value: unknown = JSON.parse(compact.slice(jsonStart));
      if (value !== null && typeof value === 'object') {
        const payload = value as Record<string, unknown>;
        const error = payload.error;
        const detail =
          error !== null && typeof error === 'object'
            ? (error as Record<string, unknown>)
            : payload;
        if (typeof detail.message === 'string') excerpt = detail.message.replace(/\s+/g, ' ');
      }
    } catch {
      // 服务报错不一定是 JSON；无法提取时仍展示原文摘要，完整报错留在详情里。
    }
  }
  return (
    <details
      className="border-destructive/30 bg-destructive/8 text-destructive-foreground rounded-lg border px-3 py-2 text-sm"
      data-testid="learn-failed"
    >
      <summary className="cursor-pointer">
        <span className="text-xs underline">这一轮没跑成 · 查看完整错误</span>
        <span className="line-clamp-2">
          {excerpt.length > 120 ? `${excerpt.slice(0, 120)}…` : excerpt}
        </span>
      </summary>
      <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all">{notice}</p>
    </details>
  );
}

// ───────────── 过程记录（输入框上方一行）─────────────

/** 过程不上页面（思考概要、每一步）：收成一行，正在跑时写正在做什么；点开看每一轮的。 */
function ProcessStrip(props: { stream: LearnStream }) {
  const { records, running, activity, thinking } = props.stream;
  const groups = useMemo(() => processGroups(records), [records]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [open, groups.length]);
  const last = groups.at(-1);
  if (last === undefined && !running) return null;
  const s = last !== undefined ? processSummary(last) : undefined;
  return (
    <div className="flex flex-col gap-1.5" data-testid="learn-process">
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 self-start rounded-sm text-xs"
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRightIcon
          className={cn('size-3.5 transition-transform duration-150', open && 'rotate-90')}
        />
        {running ? (
          <span className="flex items-center gap-1.5" data-testid="learn-activity">
            <LoaderIcon className="size-3.5 animate-spin" />
            {activity ?? (thinking !== '' ? WT.thinking : WT.writing)}
          </span>
        ) : (
          s !== undefined && WP.processHead(false, s.ms, s.thoughts, s.steps)
        )}
      </button>
      {open && (
        <div
          ref={box}
          className="bg-card/50 flex max-h-[40vh] flex-col gap-2 overflow-y-auto rounded-xl border p-3"
        >
          {groups.map((g) => (
            <ProcessFold
              key={g.line}
              group={g}
              live={running && !g.done}
              thinking={running && !g.done ? thinking : ''}
            />
          ))}
          {running && groups.every((g) => g.done) && thinking !== '' && (
            <p className="text-muted-foreground text-xs leading-5 whitespace-pre-wrap italic">
              {thinking}
            </p>
          )}
          {running && props.stream.draft.trim() !== '' && (
            <p className="text-xs leading-5 whitespace-pre-wrap">
              <span className="text-muted-foreground">它另外在写（不上页面）：</span>
              {props.stream.draft}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────── 它这一轮最后说的话（块页面 §3「普通文字」）─────────────

/**
 * 模型每轮最后几乎都会在工具之外跟学习者说一段话，提示词压不住（11-26 驱动副本实测）；页面操作只挪不写时，
 * 怎么用、下一步做什么只在这段里。所以显示在输入框上方：不上页面，下一句输入后换掉；正在写时边写边显示。
 */
function LastWords(props: { records: NumberedRecord[]; running: boolean; draft: string }) {
  const done = useMemo(() => lastWords(props.records), [props.records]);
  const streaming = props.running && props.draft.trim() !== '';
  const text = streaming ? props.draft : props.running ? '' : done;
  if (text.trim() === '') return null;
  return (
    <div
      className="bg-card/60 text-foreground/90 max-h-28 overflow-y-auto rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed shadow-xs md:max-h-48"
      data-testid="learn-last-words"
    >
      <PlainMarkdown text={text} streaming={streaming} />
    </div>
  );
}

/** 学习者最近一句之后、它在工具之外写的话（多段取最后一段）；换用块页面之前的旧轮次那时已显示在页面上，不取。 */
function lastWords(records: NumberedRecord[]): string {
  const last = lastLearnerLine(records);
  if (last === 0) return '';
  const opened = records[0]?.record;
  const contract = records.find(({ record: r }) => r.type === 'page_contract')?.line;
  if (opened?.type === 'session_opened' && opened.page === 'env' && (contract ?? Infinity) > last)
    return '';
  let text = '';
  for (const { line, record: r } of records)
    if (line > last && r.type === 'assistant_message' && r.text.trim() !== '') text = r.text;
  return text;
}

// ───────────── 这句话的处理状态（块页面 §5）─────────────

/**
 * 学习者最近的输入处理到哪：等待 / 处理中 / 完成（页面改了几处、没有变化）/ 停止 / 失败。一轮跑完的边界从正本认
 * （context_used、turn_failed、turn_stopped）；上一轮跑完之后的输入，第一条是正在处理的，后面的在等。
 */
function InputStatus(props: { records: NumberedRecord[]; running: boolean }) {
  const { records, running } = props;
  const s = useMemo(() => inputStatus(records, running), [records, running]);
  if (s === undefined) return null;
  return (
    <p
      className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs"
      data-testid="learn-input-status"
    >
      <span
        className={cn(
          'shrink-0 rounded-full px-1.5 py-px font-medium',
          s.state === '处理中'
            ? 'bg-info/10 text-info-foreground'
            : s.state === '失败'
              ? 'bg-destructive/10 text-destructive-foreground'
              : 'bg-accent text-foreground/80',
        )}
      >
        {s.state}
      </span>
      {s.detail !== '' && <span className="shrink-0">{s.detail}</span>}
      {s.text !== '' && <span className="min-w-0 truncate">「{s.text}」</span>}
    </p>
  );
}

function inputStatus(
  records: NumberedRecord[],
  running: boolean,
): { state: string; detail: string; text: string } | undefined {
  const last = lastLearnerLine(records);
  if (last === 0) return undefined;
  const said = (line: number): string => {
    const r = records.find((x) => x.line === line)?.record;
    const t =
      r?.type === 'user_message' || r?.type === 'component_action' || r?.type === 'message_edited'
        ? r.text
        : '';
    const one = t.replace(/\s+/g, ' ').trim();
    return one.length > 30 ? `${one.slice(0, 30)}…` : one;
  };
  let boundary = 0;
  const inputs: number[] = [];
  for (const { line, record: r } of records) {
    if (r.type === 'context_used' || r.type === 'turn_failed' || r.type === 'turn_stopped') {
      boundary = line;
      inputs.length = 0;
    } else if (
      r.type === 'user_message' ||
      (r.type === 'component_action' && r.awaited && r.state !== true) ||
      (r.type === 'message_edited' && r.by === 'learner')
    ) {
      inputs.push(line);
    }
  }
  if (running && inputs.length > 0) {
    const waiting = inputs.length - 1;
    return {
      state: '处理中',
      detail: waiting > 0 ? `后面还有 ${String(waiting)} 句在等` : '',
      text: said(inputs[0] ?? last),
    };
  }
  if (running) return { state: '处理中', detail: '', text: '' };
  const after = records.filter((x) => x.line > last);
  if (after.some(({ record: r }) => r.type === 'turn_failed'))
    return { state: '失败', detail: '', text: said(last) };
  if (after.some(({ record: r }) => r.type === 'turn_stopped'))
    return { state: '停止了', detail: '', text: said(last) };
  if (boundary < last) return { state: '等待', detail: '', text: said(last) };
  // 换用块页面之前的旧轮次：那时它直接写的话就显示在页面上，不按“页面没有变化”说
  const opened = records[0]?.record;
  const contract = records.find(({ record: r }) => r.type === 'page_contract')?.line;
  if (opened?.type === 'session_opened' && opened.page === 'env' && (contract ?? Infinity) > last)
    return { state: '完成', detail: '', text: said(last) };
  const n = after.filter(({ record: r }) => r.type === 'page_ops' && r.by === 'model').length;
  return {
    state: '完成',
    detail: n > 0 ? `页面改了 ${String(n)} 次` : '页面没有变化',
    text: said(last),
  };
}

// ───────────── 页面小窗 ─────────────

function PageFrame(props: {
  loopId: string;
  records: NumberedRecord[];
  loaded: boolean;
  changes: PageChanges;
  view: PageView;
  /** 学习者能改的那句在哪一行。 */
  editable: number | undefined;
  drafts: PageDraft[];
  running: boolean;
  live: boolean;
  reveal?: LearnPageProps['reveal'];
  onSelect: (q: MessageQuote | undefined) => void;
  onSelectEnd: () => void;
  onError: (e: unknown) => void;
}) {
  const { loopId, records, loaded, changes, view, editable, drafts, running, live, onError } =
    props;
  const iframe = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const restoredScroll = useRef(false);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const dark = useDark();
  const [textSize] = useTextSize();
  const panel = usePanel();
  const [base, setBase] = useState<string | undefined>(undefined);
  // 小窗地址只算一次（之后换主题、开关都发消息，不换地址、不重载）
  const [src, setSrc] = useState<string | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    api
      .pageBase(loopId)
      .then((r) => {
        if (alive) setBase(r.base);
      })
      .catch(onError);
    return () => {
      alive = false;
    };
  }, [loopId, onError]);
  const initial = useRef({ dark, live, textSize });
  useEffect(() => {
    if (base === undefined) return;
    const q = new URLSearchParams({
      theme: initial.current.dark ? 'dark' : 'light',
      live: initial.current.live ? '1' : '0',
      size: String(initial.current.textSize),
    });
    setSrc(`${base}now/index.html?${q.toString()}`);
  }, [base]);

  const post = useCallback((m: PageFrameIn) => {
    iframe.current?.contentWindow?.postMessage({ ...m, studium: 1 }, '*');
  }, []);

  const marks = { marks: changes.marks, gone: changes.gone };
  const latest = useRef({ marks, dark, textSize, live, view, editable, drafts, running });
  latest.current = { marks, dark, textSize, live, view, editable, drafts, running };
  /** 小窗还没画过的页面操作行（画好会各回一个 applied）。 */
  const pendingLines = useRef<number[]>([]);
  const postTree = useCallback(() => {
    const l = latest.current;
    const lines = pendingLines.current;
    pendingLines.current = [];
    post({
      kind: 'tree',
      view: l.view,
      lines,
      ...(l.editable !== undefined ? { editable: l.editable } : {}),
    });
  }, [post]);
  const revealRef = useRef(props.reveal);
  revealRef.current = props.reveal;
  const postReveal = useCallback(() => {
    const target = revealRef.current;
    if (target !== undefined && loadedRef.current)
      post({ kind: 'reveal', id: target.path, text: target.text });
  }, [post]);
  useEffect(() => {
    if (ready.current && loaded) postReveal();
  }, [props.reveal, loaded, postReveal]);

  // 正本里新来的页面操作：告诉核心收到了（页面工具在等），随下一次递树交给小窗。打开页面前已有的不算
  const seen = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const top = records.at(-1)?.line ?? 0;
    if (seen.current === undefined) {
      seen.current = top;
      return;
    }
    for (const { line, record: r } of records) {
      if (line <= seen.current || r.type !== 'page_ops') continue;
      api.pageApplied(loopId, { line, received: true }).catch(onError);
      pendingLines.current.push(line);
    }
    seen.current = Math.max(seen.current, top);
  }, [records, loaded, loopId, onError]);

  // 先递树、再递标记：标记要找得到刚画出来的那几块
  const treeKey = `${JSON.stringify(view)}:${String(editable)}`;
  useEffect(() => {
    if (ready.current && loaded) postTree();
  }, [treeKey, loaded, postTree]);
  const marksKey = JSON.stringify(marks);
  useEffect(() => {
    if (ready.current) post({ kind: 'marks', ...latest.current.marks });
  }, [marksKey, post]);
  const draftKey = JSON.stringify(drafts);
  useEffect(() => {
    if (ready.current)
      post({ kind: 'draft', drafts: latest.current.drafts, running: latest.current.running });
  }, [draftKey, running, post]);
  useEffect(() => {
    if (ready.current) post({ kind: 'theme', dark, size: textSize });
  }, [dark, textSize, post]);
  useEffect(() => {
    if (ready.current) post({ kind: 'live', live });
  }, [live, post]);

  // 小窗递来的话
  const cb = useRef(props);
  cb.current = props;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = iframe.current?.contentWindow;
      if (win === null || win === undefined || e.source !== win) return;
      const m = pageFrameOut(e.data);
      if (m === undefined) return;
      const { live: isLive } = latest.current;
      switch (m.kind) {
        case 'scroll':
          saveScrollPosition(loopId, { top: m.y, atBottom: false });
          break;
        case 'ready': {
          ready.current = true;
          const l = latest.current;
          post({ kind: 'theme', dark: l.dark, size: l.textSize });
          post({ kind: 'live', live: l.live });
          if (!restoredScroll.current) {
            restoredScroll.current = true;
            const saved = readScrollPosition(loopId);
            if (saved !== undefined) post({ kind: 'restore-scroll', y: saved.top });
          }
          if (loadedRef.current) postTree();
          post({ kind: 'marks', ...l.marks });
          post({ kind: 'draft', drafts: l.drafts, running: l.running });
          postReveal();
          break;
        }
        case 'applied':
          api.pageApplied(loopId, { line: m.line, errors: m.errors }).catch(onError);
          break;
        case 'error':
          if (!isLive) break;
          api
            .screenError(loopId, {
              component: m.block ?? '页面',
              version: m.version ?? 0,
              message: m.message,
            })
            .catch(onError);
          break;
        case 'action':
          if (!isLive) break;
          api
            .screenAction(loopId, {
              component: m.from ?? '页面',
              text: m.text,
              ...(m.wait ? { awaited: true } : {}),
            })
            .catch(onError);
          break;
        case 'state':
          if (!isLive) break;
          api
            .screenAction(loopId, { component: m.from ?? '页面', text: m.text, state: true })
            .catch(onError);
          break;
        case 'select':
          if (m.text === '') {
            cb.current.onSelectEnd();
            break;
          }
          cb.current.onSelect({
            text: m.text,
            ...(m.block !== undefined ? { block: m.block } : {}),
            ...(m.version !== undefined ? { version: m.version } : {}),
            ...(m.before !== undefined ? { before: m.before } : {}),
            ...(m.after !== undefined ? { after: m.after } : {}),
          });
          break;
        case 'select-end':
          cb.current.onSelectEnd();
          break;
        case 'edit-last':
          if (!isLive) break;
          api.editLast(loopId, m.text).catch(onError);
          break;
        case 'cite':
          panel.show({
            kind: 'source',
            material: m.material,
            file: m.file,
            from: m.from,
            to: m.to,
          });
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loopId, post, postTree, postReveal, onError, panel]);

  if (src === undefined) {
    return <p className="text-muted-foreground min-h-0 flex-1 p-4 text-sm">{WP.pageLoading}</p>;
  }
  return (
    <iframe
      ref={iframe}
      title="学习页面"
      sandbox="allow-scripts"
      src={src}
      data-testid="learn-env-frame"
      style={{ colorScheme: dark ? 'dark' : 'light' }}
      className="bg-background min-h-0 w-full flex-1 border-0"
    />
  );
}

/** 学习对话最后一次写话或改页面之后没跑成的那一轮（对话栏里说一句）。 */
function failedSinceText(records: NumberedRecord[]): { notice?: string } | undefined {
  let last = 0;
  for (const { line, record: r } of records) {
    if (
      r.type === 'assistant_message' ||
      (r.type === 'page_change' && r.by === 'model') ||
      (r.type === 'page_ops' && r.by === 'model')
    )
      last = line;
  }
  const f = records
    .flatMap(({ line, record: r }) => (line > last && r.type === 'turn_failed' ? [r] : []))
    .at(-1);
  if (f === undefined) return undefined;
  return f.notice !== undefined ? { notice: f.notice } : {};
}
