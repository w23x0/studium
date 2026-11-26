// 旧学习只读看（W23 起）：W12–W22 的竖流学习页与更早的学习都在这里显示，不能再说话（要接着学回项目另开）。
// 页面从正本放一遍算出来（shared/stream-page.ts），从上往下一列：学习对话写的话、学习者的话、组件（可嵌在文字中间，
// `[[组件:名字]]`）；改过的文字原地标出改了什么，换过版的组件标“第 N 版”，都能点开看以前的样子。W12 前的学习组件
// 接在第一次交上那里、显示最后一版。
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDownIcon, ChevronRightIcon, HistoryIcon } from 'lucide-react';
import { PlainMarkdown } from '@/components/assistant-ui/markdown-text';
import type { OldComponentsResponse } from '../../../shared/screen.ts';
import { inlineParts, replayStream, type StreamBlock } from '../../../shared/stream-page.ts';
import { localMinute } from '../../../shared/time.ts';
import { api } from '../../api.ts';
import { processGroups } from '../../process-model.ts';
import { textChanges } from '../../text-changes.ts';
import { W } from '../../wording.ts';
import { WP } from '../../wording-page.ts';
import { WT } from '../../wording-tools.ts';
import { TopBar } from '../top-bar.tsx';
import { ComponentFrame } from './component-frame.tsx';
import { LearnerBubble } from './learner-bubble.tsx';
import { ProcessFold } from './process-fold.tsx';
import type { LearnPageProps, LearnStream } from './learn-page.tsx';

export function StreamPage(props: LearnPageProps & { stream: LearnStream }) {
  const { sessionId, onError } = props;
  const { records } = props.stream;
  const opened = records[0]?.record;
  // W12 前开的学习：组件不在竖流里，单取每个组件的最后一版
  const old = opened?.type !== 'session_opened' || opened.page !== 'stream';
  const oldComponents = useOldComponents(sessionId, old, onError);
  const page = useMemo(() => replayStream(records), [records]);
  const atOf = useMemo(() => new Map(records.map((r) => [r.line, r.record.at])), [records]);
  const components = useMemo(
    () =>
      new Map(
        [...page.on, ...page.off]
          .filter((b) => b.kind === 'component' && b.name !== undefined)
          .map((b) => [b.name ?? '', b]),
      ),
    [page],
  );
  const groups = useMemo(() => (old ? [] : processGroups(records)), [old, records]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="learn-page" data-page="stream">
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
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-(--gutter) py-4"
          data-testid="learn-stream"
        >
          <p className="text-muted-foreground text-sm" data-testid="old-loop-note">
            {WP.oldLoop}
          </p>
          {[
            ...page.on
              .filter((b) => b.inline !== true)
              .map((b) => ({
                line: b.line,
                key: b.id,
                node: (
                  <StreamBlockView
                    b={b}
                    at={atOf.get(b.line)}
                    components={components}
                    loopId={sessionId}
                    onError={onError}
                  />
                ),
              })),
            ...groups.map((g) => ({
              line: g.line,
              key: `process:${String(g.line)}`,
              node: <ProcessFold group={g} live={false} thinking="" />,
            })),
            // W12 前的学习：组件放在第一次交上那里，显示最后一版
            ...oldComponents.map((c) => ({
              line: c.line,
              key: `old:${c.component}`,
              node: (
                <ComponentFrame
                  loopId={sessionId}
                  component={c.component}
                  version={c.version}
                  blocks={c.blocks}
                  live={false}
                  title={c.pointer}
                  onError={onError}
                />
              ),
            })),
          ]
            .sort((a, b) => a.line - b.line)
            .map((x) => (
              <Fragment key={x.key}>{x.node}</Fragment>
            ))}
        </div>
      </div>
    </div>
  );
}

/** 页面上的一块（只读）。 */
function StreamBlockView(props: {
  b: StreamBlock;
  at: string | undefined;
  components: Map<string, StreamBlock>;
  loopId: string;
  onError: (e: unknown) => void;
}) {
  const { b } = props;
  const [old, setOld] = useState<number | undefined>(undefined);
  const history = b.history ?? [];
  const shown = old !== undefined ? (history[old] ?? b.text) : b.text;
  let body: ReactNode;
  switch (b.kind) {
    case 'text': {
      const parts = (text: string, gone: boolean) =>
        inlineParts(text).map((p, i) =>
          p.kind === 'text' ? (
            <PlainMarkdown key={i} text={p.text} />
          ) : gone ? (
            <p key={i}>{WP.componentName(p.name)}</p>
          ) : (
            <InlineComponent
              key={i}
              name={p.name}
              block={props.components.get(p.name)}
              loopId={props.loopId}
              onError={props.onError}
            />
          ),
        );
      // 改过的文字：从第一版到现在，删掉的划线、新加的接在后面并在左边标一道（看以前的版本时照原样显示）
      const first = history[0];
      body = (
        <div className="flex flex-col gap-3">
          {old === undefined && first !== undefined
            ? textChanges(first, b.text).map((c, i) =>
                c.kind === 'same' ? (
                  <Fragment key={i}>{parts(c.text, false)}</Fragment>
                ) : c.kind === 'del' ? (
                  <Removed key={i} text={c.text}>
                    {parts(c.text, true)}
                  </Removed>
                ) : (
                  <div
                    key={i}
                    data-testid="text-added"
                    className="border-primary/40 flex flex-col gap-3 border-s-2 ps-3"
                  >
                    {parts(c.text, false)}
                  </div>
                ),
              )
            : parts(shown, false)}
        </div>
      );
      break;
    }
    case 'learner':
      body = (
        <LearnerBubble
          text={b.text}
          {...(b.quotes !== undefined ? { quotes: b.quotes } : {})}
          {...(b.op !== undefined ? { op: b.op } : {})}
          {...(b.tidied !== undefined ? { tidied: b.tidied } : {})}
          editable={false}
          onError={props.onError}
        />
      );
      break;
    case 'component':
      body = (
        <InlineComponent
          name={b.name ?? ''}
          block={b}
          loopId={props.loopId}
          onError={props.onError}
        />
      );
      break;
  }
  return (
    <div data-block={b.id} className="group/block relative flex min-w-0 flex-col gap-1">
      {body}
      <div className="flex items-center gap-2 text-[0.7rem]">
        {props.at !== undefined && (
          <span
            data-testid="block-time"
            className="text-muted-foreground opacity-0 transition-opacity group-hover/block:opacity-100"
          >
            {localMinute(props.at)}
            {b.edited === true ? ` · ${WT.edited}` : ''}
          </span>
        )}
        {b.kind === 'text' && history.length > 0 && (
          <Versions
            label={WP.editedMark}
            count={history.length + 1}
            shown={old === undefined ? history.length : old}
            onShow={(i) => setOld(i === history.length ? undefined : i)}
          />
        )}
      </div>
    </div>
  );
}

/** 组件（单独一块，或嵌在文字里）：上方名字与“第 N 版”，能点开看旧版（W12 §4.7）。 */
function InlineComponent(props: {
  name: string;
  block: StreamBlock | undefined;
  loopId: string;
  onError: (e: unknown) => void;
}) {
  const [old, setOld] = useState<number | undefined>(undefined);
  const b = props.block;
  if (b === undefined) {
    return <p className="text-muted-foreground text-xs">{WP.componentMissing(props.name)}</p>;
  }
  const history = b.history ?? [];
  const version = old !== undefined ? old + 1 : (b.version ?? 1);
  const html = old !== undefined ? (history[old] ?? b.text) : b.text;
  return (
    <div className="flex flex-col gap-1" data-testid="stream-component">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">{WP.componentName(props.name)}</span>
        {history.length > 0 && (
          <Versions
            label={WP.versionMark(b.version ?? 1)}
            count={history.length + 1}
            shown={old === undefined ? history.length : old}
            onShow={(i) => setOld(i === history.length ? undefined : i)}
          />
        )}
      </div>
      <ComponentFrame
        loopId={props.loopId}
        component={props.name}
        version={version}
        blocks={[{ id: 'b1', html }]}
        live={false}
        title={props.name}
        onError={props.onError}
      />
    </div>
  );
}

/** 改动标记（常驻，W12 §4.7）：点开列出各版，点哪版看哪版；最后一版是现在的。 */
function Versions(props: {
  label: string;
  count: number;
  shown: number;
  onShow: (i: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center gap-1" data-testid="version-mark">
      <button
        type="button"
        className="text-primary/80 hover:text-primary flex items-center gap-1"
        onClick={() => setOpen((x) => !x)}
      >
        <HistoryIcon className="size-3" />
        {props.label}
      </button>
      {open && (
        <span className="flex items-center gap-1">
          {Array.from({ length: props.count }, (_, i) => (
            <button
              key={i}
              type="button"
              data-testid="version-pick"
              className={
                i === props.shown
                  ? 'bg-primary/10 text-primary rounded px-1'
                  : 'text-muted-foreground hover:text-foreground rounded px-1'
              }
              onClick={() => props.onShow(i)}
            >
              {i === props.count - 1 ? WP.versionNow : WP.versionN(i + 1)}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** 大段删除（字数或行数过这条线）先折起来（11-05 #92）：学习对话改大段文字时，划掉的旧文不占满一屏。 */
const LONG_REMOVAL_CHARS = 200;
const LONG_REMOVAL_LINES = 4;

/** 改过的文字里删掉的一段：短的直接划线；长的先折成一行，点开再看划掉的原文。 */
function Removed(props: { text: string; children: ReactNode }) {
  const long =
    props.text.length > LONG_REMOVAL_CHARS || props.text.split('\n').length > LONG_REMOVAL_LINES;
  const [open, setOpen] = useState(false);
  const struck = (
    <div
      data-testid="text-removed"
      className="text-muted-foreground flex flex-col gap-3 line-through"
    >
      {props.children}
    </div>
  );
  if (!long) return struck;
  return (
    <div className="flex flex-col gap-2" data-testid="text-removed-long">
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-sm"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        {open ? WP.removedFold : WP.removedFolded(props.text.replace(/\s+/g, '').length)}
      </button>
      {open && struck}
    </div>
  );
}

/** 不是竖流开的旧学习的组件：每个一份最后一版；竖流的不去取。 */
function useOldComponents(
  sessionId: string,
  old: boolean,
  onError: (e: unknown) => void,
): OldComponentsResponse['components'] {
  const [components, setComponents] = useState<OldComponentsResponse['components']>([]);
  useEffect(() => {
    if (!old) return;
    let alive = true;
    api
      .oldComponents(sessionId)
      .then((r) => {
        if (alive) setComponents(r.components);
      })
      .catch(onError);
    return () => {
      alive = false;
    };
  }, [sessionId, old, onError]);
  return components;
}
