// 标准学习环境的学习页（`docs/设计/会话/学习对话.md` §11）。W25 起是统一学习环境（试验中）：学习者眼前只有一份页面，
// 没有另外的对话栏。
// · 页面：跑在一个不同源、只给脚本的小窗里（底座见 src/page-runtime/）。他说的话、学习对话直接写的话、放进表的内容文件
//   按页面上的表画（从正本算：src/shared/page-env.ts 的 pageFlow，连同这一轮接下来写到哪一项后面），正在写的那段也递给
//   小窗、显示在那一项后面。这一轮改了、挪了的已有内容和放到别处的新内容（pageMarks），小窗在那一处标出来并给跳过去的入口。
// · 页面下方：过程记录收成一行（点开看每一轮的思考概要与步骤）、没跑成的提示、输入框。选中页面上的文字收进输入框
//   （指回说话时那一版页面）。
// 小窗只建一次：改动、页面上的表、换浅色 / 深色、标记都发消息给它，不换 key、不重载（W23 缺口 3）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, LoaderIcon } from 'lucide-react';
import { InputComposer, type ComposerHandle } from '@/components/input/composer';
import { ConnectionStatus } from '../input/connection-status.tsx';
import {
  pageFlow,
  pageFrameOut,
  pageMarks,
  type PageFlow,
  type PageFrameIn,
  type PageMark,
} from '../../../shared/page-env.ts';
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
  const { records, running, draft } = props.stream;
  const ended = useMemo(() => threadEnded(records), [records]);
  const context = useMemo(() => latestContext(records), [records]);
  const flow = useMemo(() => pageFlow(records), [records]);
  const marks = useMemo(() => pageMarks(records, flow), [records, flow]);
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
      <div className="shrink-0">
        <TopBar
          hideNavigation={compact}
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
        marks={marks}
        flow={flow}
        editable={editable}
        draft={draft}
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
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-3 py-2 md:pb-3">
          {!running && failed !== undefined && <FailureNotice notice={failed.notice} />}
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
      <p className="text-destructive text-sm" data-testid="learn-failed">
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
    <details className="text-destructive text-sm" data-testid="learn-failed">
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
        className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 self-start text-xs"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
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
        <div ref={box} className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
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
        </div>
      )}
    </div>
  );
}

// ───────────── 页面小窗 ─────────────

function PageFrame(props: {
  loopId: string;
  records: NumberedRecord[];
  loaded: boolean;
  marks: PageMark[];
  /** 页面上的表（各项从上到下，这一轮接下来写到哪一项后面）。 */
  flow: PageFlow;
  /** 学习者能改的那句在哪一行。 */
  editable: number | undefined;
  /** 正在写的那段话。 */
  draft: string;
  running: boolean;
  live: boolean;
  reveal?: LearnPageProps['reveal'];
  onSelect: (q: MessageQuote | undefined) => void;
  onSelectEnd: () => void;
  onError: (e: unknown) => void;
}) {
  const { loopId, records, loaded, marks, flow, editable, draft, running, live, onError } = props;
  const iframe = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const restoredScroll = useRef(false);
  // 记录读完没有：没读完时页面上的表还不全，先不递（读完那一下会递）
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const dark = useDark();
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
  const initial = useRef({ dark, live });
  useEffect(() => {
    if (base === undefined) return;
    const q = new URLSearchParams({
      theme: initial.current.dark ? 'dark' : 'light',
      live: initial.current.live ? '1' : '0',
    });
    setSrc(`${base}now/index.html?${q.toString()}`);
  }, [base]);

  const post = useCallback((m: PageFrameIn) => {
    iframe.current?.contentWindow?.postMessage({ ...m, studium: 1 }, '*');
  }, []);

  // 最新的页面上的表 / 标记 / 主题 / 开关：小窗（重新）加载好时补发
  const latest = useRef({ marks, dark, live, flow, editable, draft, running });
  latest.current = { marks, dark, live, flow, editable, draft, running };
  const postFlow = useCallback(() => {
    const l = latest.current;
    post({
      kind: 'flow',
      flow: l.flow,
      ...(l.editable !== undefined ? { editable: l.editable } : {}),
    });
  }, [post]);
  const lastPageLine = useRef(0);
  const revealRef = useRef(props.reveal);
  revealRef.current = props.reveal;
  const postReveal = useCallback(() => {
    const target = revealRef.current;
    if (target !== undefined && loadedRef.current)
      post({ kind: 'reveal', path: target.path, text: target.text });
  }, [post]);
  useEffect(() => {
    if (ready.current && loaded) postReveal();
  }, [props.reveal, loaded, postReveal]);

  // 正本里新来的页面改动：叫小窗局部刷新，并告诉核心收到了（页面工具在等）。打开页面前已有的不算
  const seen = useRef<number | undefined>(undefined);
  const waiting = useRef<{ line: number; paths: string[] }[]>([]);
  useEffect(() => {
    if (!loaded) return;
    const top = records.at(-1)?.line ?? 0;
    if (seen.current === undefined) {
      seen.current = top;
      for (const r of records) if (r.record.type === 'page_change') lastPageLine.current = r.line;
      return;
    }
    for (const { line, record: r } of records) {
      if (line <= seen.current || r.type !== 'page_change') continue;
      lastPageLine.current = line;
      api.pageApplied(loopId, { line, received: true }).catch(onError);
      const change = { line, paths: r.files.map((f) => f.path) };
      if (ready.current) post({ kind: 'apply', ...change });
      else waiting.current.push(change);
    }
    seen.current = Math.max(seen.current, top);
  }, [records, loaded, loopId, post, onError]);

  // 先递页面上的表、再递标记：标记要找得到刚画出来的那几项
  const flowKey = `${JSON.stringify(flow)}:${String(editable)}`;
  useEffect(() => {
    if (ready.current && loaded) postFlow();
  }, [flowKey, loaded, postFlow]);
  const marksKey = JSON.stringify(marks);
  useEffect(() => {
    if (ready.current) post({ kind: 'marks', marks: latest.current.marks });
  }, [marksKey, post]);
  useEffect(() => {
    if (ready.current) post({ kind: 'draft', text: draft, running });
  }, [draft, running, post]);
  useEffect(() => {
    if (ready.current) post({ kind: 'theme', dark });
  }, [dark, post]);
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
          post({ kind: 'theme', dark: l.dark });
          post({ kind: 'live', live: l.live });
          if (!restoredScroll.current) {
            restoredScroll.current = true;
            const saved = readScrollPosition(loopId);
            if (saved !== undefined) post({ kind: 'restore-scroll', y: saved.top });
          }
          if (loadedRef.current) postFlow();
          post({ kind: 'marks', marks: l.marks });
          post({ kind: 'draft', text: l.draft, running: l.running });
          postReveal();
          // 加载请求可能早于这些改动；就绪后真正补应用，由小窗交回结果，不能直接报成功。
          for (const change of waiting.current) post({ kind: 'apply', ...change });
          waiting.current = [];
          break;
        }
        case 'applied':
          api.pageApplied(loopId, { line: m.line, errors: m.errors }).catch(onError);
          break;
        case 'error':
          if (!isLive) break;
          api
            .screenError(loopId, {
              component: m.file ?? '页面',
              version: lastPageLine.current,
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
            ...(m.file !== undefined ? { file: m.file } : {}),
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
  }, [loopId, post, postFlow, postReveal, onError, panel]);

  if (src === undefined) {
    return <p className="text-muted-foreground p-4 text-sm">{WP.pageLoading}</p>;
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
    if (r.type === 'assistant_message' || (r.type === 'page_change' && r.by === 'model'))
      last = line;
  }
  const f = records
    .flatMap(({ line, record: r }) => (line > last && r.type === 'turn_failed' ? [r] : []))
    .at(-1);
  if (f === undefined) return undefined;
  return f.notice !== undefined ? { notice: f.notice } : {};
}
