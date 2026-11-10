// 标准学习环境的学习页（W23，`docs/设计/会话/学习对话.md` §11）：两块。
// · 页面：学习对话用页面工具编辑出来的学习呈现环境，跑在一个不同源、只给脚本的小窗里（底座见 src/page-runtime/）；上方
//   “刚改了”一条列出学习者上次说话之后改过的地方，点一下滚过去，页面里改到的地方也标出来（§11.3 改动必须可察觉）。
// · 对话栏：学习者的话、学习对话写的普通话、过程记录，按时间排（对话的时间顺序与呈现的组织分开处理）；宽屏在右，窄屏在
//   页面下方、默认收着只露最近两条。输入框在对话栏下面；选中页面上的文字收进输入框（指回说话时那一版页面）。
// 小窗只建一次：改动、换浅色 / 深色、标记都发消息给它，不换 key、不重载（W23 缺口 3）。
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { ChevronDownIcon, ChevronUpIcon, LoaderIcon } from 'lucide-react';
import { PlainMarkdown } from '@/components/assistant-ui/markdown-text';
import { InputComposer, type ComposerHandle } from '@/components/input/composer';
import {
  pageFrameOut,
  pageLabel,
  pageMarks,
  type PageFrameIn,
  type PageMark,
} from '../../../shared/page-env.ts';
import type { MessageQuote, NumberedRecord } from '../../../shared/records.ts';
import { threadEnded } from '../../../shared/threads.ts';
import { latestContext } from '../../../shared/usage.ts';
import { api } from '../../api.ts';
import { usePanel } from '../../panel.ts';
import { processGroups, type ProcessGroup } from '../../process-model.ts';
import { useDark } from '../../theme.ts';
import { lastEditable } from '../../thread-model.ts';
import { cn } from '../../lib/utils.ts';
import { W } from '../../wording.ts';
import { WP } from '../../wording-page.ts';
import { WT } from '../../wording-tools.ts';
import { ConversationControls } from '../model/conversation-controls.tsx';
import { TopBar } from '../top-bar.tsx';
import { LearnerBubble } from './learner-bubble.tsx';
import { ProcessFold } from './process-fold.tsx';
import type { LearnPageProps, LearnStream } from './learn-page.tsx';

export function EnvPage(props: LearnPageProps & { stream: LearnStream }) {
  const { sessionId, onError } = props;
  const { records, running } = props.stream;
  const ended = useMemo(() => threadEnded(records), [records]);
  const context = useMemo(() => latestContext(records), [records]);
  const marks = useMemo(() => pageMarks(records), [records]);
  const composer = useRef<ComposerHandle>(null);
  const frame = useRef<PageFrameHandle>(null);
  // 正在选着的那段：选完（松开）、点进输入框、发送前收进输入框（同旧学习页 11-06 的做法）
  const pending = useRef<MessageQuote | undefined>(undefined);
  const keepPending = useCallback(() => {
    const p = pending.current;
    if (p === undefined) return;
    pending.current = undefined;
    composer.current?.addQuote(p);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="learn-page" data-page="env">
      <div className="shrink-0">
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
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ChangedBar marks={marks} onReveal={(path) => frame.current?.reveal(path)} />
          <PageFrame
            ref={frame}
            loopId={sessionId}
            records={records}
            loaded={props.stream.loaded}
            marks={marks}
            live={!ended}
            onSelect={(q) => {
              pending.current = q;
            }}
            onSelectEnd={keepPending}
            onError={onError}
          />
        </div>
        <div className="flex min-h-0 shrink-0 flex-col border-t lg:w-[26rem] lg:border-s lg:border-t-0">
          <Lane {...props} />
          <div className="shrink-0 px-3 pt-2 pb-3" data-testid="learn-composer">
            <InputComposer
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
              onSend={async (text, quotes) => {
                await api.send(sessionId, text, quotes);
              }}
              {...(context !== undefined ? { contextTokens: context } : {})}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────── “刚改了”一条 ─────────────

function ChangedBar(props: { marks: PageMark[]; onReveal: (path: string) => void }) {
  if (props.marks.length === 0) return null;
  return (
    <div
      className="bg-primary/5 flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-xs"
      data-testid="page-changed"
    >
      <span className="text-primary font-medium">{WP.changedHead}</span>
      {props.marks.map((m) => (
        <button
          key={m.path}
          type="button"
          disabled={m.deleted}
          title={m.path}
          className="border-primary/30 text-primary hover:bg-primary/10 rounded-full border px-2 py-0.5 disabled:line-through disabled:opacity-60"
          onClick={() => props.onReveal(m.path)}
        >
          {pageLabel(m.path)}
          {m.deleted
            ? ` · ${WP.changedGone}`
            : !m.existed
              ? ` · ${WP.changedNew}`
              : m.compare
                ? ` · ${WP.changedCompare}`
                : ''}
        </button>
      ))}
    </div>
  );
}

// ───────────── 页面小窗 ─────────────

interface PageFrameHandle {
  reveal: (path: string) => void;
}

function PageFrame(props: {
  ref: Ref<PageFrameHandle>;
  loopId: string;
  records: NumberedRecord[];
  loaded: boolean;
  marks: PageMark[];
  live: boolean;
  onSelect: (q: MessageQuote | undefined) => void;
  onSelectEnd: () => void;
  onError: (e: unknown) => void;
}) {
  const { loopId, records, loaded, marks, live, onError } = props;
  const iframe = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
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

  // 最新的标记 / 主题 / 开关：小窗（重新）加载好时补发
  const latest = useRef({ marks, dark, live });
  latest.current = { marks, dark, live };
  const lastPageLine = useRef(0);

  // 正本里新来的页面改动：叫小窗局部刷新，并告诉核心收到了（页面工具在等）。打开页面前已有的不算
  const seen = useRef<number | undefined>(undefined);
  const waiting = useRef<number[]>([]);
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
      if (ready.current) post({ kind: 'apply', line, paths: r.files.map((f) => f.path) });
      else waiting.current.push(line);
    }
    seen.current = Math.max(seen.current, top);
  }, [records, loaded, loopId, post, onError]);

  const marksKey = JSON.stringify(marks);
  useEffect(() => {
    if (ready.current) post({ kind: 'marks', marks: latest.current.marks });
  }, [marksKey, post]);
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
        case 'ready': {
          ready.current = true;
          const l = latest.current;
          post({ kind: 'theme', dark: l.dark });
          post({ kind: 'live', live: l.live });
          post({ kind: 'marks', marks: l.marks });
          // 加载期间来的改动：重新加载的已是最新，直接算应用过
          for (const line of waiting.current) {
            api.pageApplied(loopId, { line, errors: [] }).catch(onError);
          }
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
  }, [loopId, post, onError, panel]);

  // 交给外面：滚到某个文件
  useImperativeHandle(props.ref, () => ({ reveal: (path) => post({ kind: 'reveal', path }) }), [
    post,
  ]);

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

// ───────────── 对话栏 ─────────────

type LaneItem =
  | {
      kind: 'learner';
      line: number;
      text: string;
      quotes?: MessageQuote[];
      op?: string;
      tidied?: string;
    }
  | { kind: 'model'; line: number; text: string }
  | { kind: 'process'; line: number; group: ProcessGroup };

/** 对话栏里按时间排的几样：学习者的话（改过的显示改后的，改前那句之后的回答不再显示）、学习对话的普通话、过程记录。 */
function laneItems(records: NumberedRecord[]): LaneItem[] {
  const out: LaneItem[] = [];
  const tidied = new Map<number, string>();
  for (const { record: r } of records) if (r.type === 'message_tidied') tidied.set(r.line, r.text);
  for (const { line, record: r } of records) {
    switch (r.type) {
      case 'user_message': {
        const t = tidied.get(line);
        out.push({
          kind: 'learner',
          line,
          text: r.text,
          ...(r.quotes !== undefined && r.quotes.length > 0 ? { quotes: r.quotes } : {}),
          ...(t !== undefined ? { tidied: t } : {}),
        });
        break;
      }
      case 'component_action':
        if (r.awaited && r.state !== true) {
          out.push({ kind: 'learner', line, text: r.text, op: r.component });
        }
        break;
      case 'assistant_message':
        if (r.text.trim() !== '') out.push({ kind: 'model', line, text: r.text });
        break;
      case 'message_edited': {
        if (r.by !== 'learner') break;
        const from = r.line;
        for (let i = out.length - 1; i >= 0; i--) {
          const it = out[i];
          if (it === undefined) continue;
          if (it.kind === 'learner' && it.line === from) out[i] = { ...it, text: r.text };
          else if (it.kind === 'model' && it.line > from) out.splice(i, 1);
        }
        break;
      }
      default:
        break;
    }
  }
  for (const g of processGroups(records)) out.push({ kind: 'process', line: g.line, group: g });
  return out.sort((a, b) => a.line - b.line);
}

/** 窄屏收着时露几条。 */
const LANE_PEEK = 2;

function Lane(props: LearnPageProps & { stream: LearnStream }) {
  const { sessionId, onError } = props;
  const { records, draft, running, activity, thinking } = props.stream;
  const items = useMemo(() => laneItems(records), [records]);
  const editable = useMemo(() => lastEditable(records, running), [records, running]);
  const failed = useMemo(() => failedSinceText(records), [records]);
  const [open, setOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const openGroup = running ? items.find((i) => i.kind === 'process' && !i.group.done) : undefined;
  const size = items.length + draft.length + thinking.length;
  useEffect(() => {
    const el = scroller.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [size, open]);

  const node = (it: LaneItem): ReactNode => {
    switch (it.kind) {
      case 'learner':
        return (
          <LearnerBubble
            text={it.text}
            {...(it.quotes !== undefined ? { quotes: it.quotes } : {})}
            {...(it.op !== undefined ? { op: it.op } : {})}
            {...(it.tidied !== undefined ? { tidied: it.tidied } : {})}
            editable={editable === it.line}
            onEdit={(text) => api.editLast(sessionId, text)}
            onError={onError}
          />
        );
      case 'model':
        return (
          <div className="text-[0.95rem]">
            <PlainMarkdown text={it.text} />
          </div>
        );
      case 'process':
        return (
          <ProcessFold
            group={it.group}
            live={running && !it.group.done}
            thinking={running && !it.group.done ? thinking : ''}
          />
        );
    }
  };

  const hidden = open ? 0 : Math.max(0, items.length - LANE_PEEK);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 窄屏：收着时只露最近几条，点开看全部 */}
      {items.length > LANE_PEEK && (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1 px-3 pt-2 text-xs lg:hidden"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <ChevronDownIcon className="size-3" /> : <ChevronUpIcon className="size-3" />}
          {open ? WP.laneCollapse : WP.laneShowAll(items.length)}
        </button>
      )}
      <div
        ref={scroller}
        className={cn(
          'flex min-h-0 flex-col gap-3 overflow-y-auto px-3 py-3',
          open ? 'max-h-[45vh] lg:max-h-none' : 'max-h-[30vh] lg:max-h-none',
          'lg:flex-1',
        )}
        data-testid="learn-lane"
      >
        {items.length === 0 && !running && (
          <p className="text-muted-foreground text-sm">{WP.laneEmpty}</p>
        )}
        {items.map((it, i) => (
          <div
            key={`${it.kind}:${String(it.line)}`}
            className={cn(i < hidden && 'hidden lg:block')}
          >
            {node(it)}
          </div>
        ))}
        {!running && failed !== undefined && (
          <p className="text-destructive text-sm" data-testid="learn-failed">
            {WP.failed(failed.notice)}
          </p>
        )}
        {running && (
          <div className="border-primary/30 border-s-2 ps-3" data-testid="learn-draft">
            {draft !== '' ? (
              <PlainMarkdown text={draft} streaming />
            ) : (
              <span
                className="text-muted-foreground flex items-center gap-2 text-sm"
                data-testid="learn-activity"
              >
                <LoaderIcon className="size-4 animate-spin" />
                {activity ?? (thinking !== '' ? WT.thinking : WT.writing)}
              </span>
            )}
            {openGroup === undefined && thinking !== '' && (
              <p className="text-muted-foreground mt-2 text-xs leading-5 whitespace-pre-wrap italic">
                {thinking}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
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
