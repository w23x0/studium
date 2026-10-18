// 项目页的对话列表（只列一遍）：项目里的学习、谈话、复盘、写产出对话按 进行中 · 没学完 · 学完了 · 其他 分组。
// 进行中含先放一放的、等补完回来的（小字标出）；没学完的行上写缺在哪、打算何时、从哪接上，带“接着学”；
// 岔出去补的、接着学的缩进在来源那段下面并标来历。主对话不在列表里，组头旁有“打开项目对话”。
// 同时开着太多时顶上提醒一句。每段学习后面的“这次学习的依据”只在开发者模式下有。左栏删掉（藏起来）的对话这里照样列。
import { useState, type ReactNode } from 'react';
import {
  CircleCheckIcon,
  CircleDotIcon,
  CircleParkingIcon,
  HistoryIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PenLineIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import type {
  LoopLoad,
  ParkingView,
  ProjectOverview,
  SessionSummary,
} from '../../shared/protocol.ts';
import { Button } from '@/components/ui/button';
import { shortTime } from '../evidence-model.ts';
import { useOpenSession } from '../open-session.ts';
import { usePanel } from '../panel.ts';
import { chatGroups, type ChatGroupName, type ChatRow } from '../project-page-model.ts';
import { useSetting } from '../settings.ts';
import { learnerShelveNote } from '../thread-model.ts';
import { W } from '../wording.ts';
import { Badge } from './evidence/parts.tsx';
import { useReviewIds } from './longterm/reviews.tsx';
import { useGoOnWith } from './longterm/today.tsx';

const GROUP_ICON: Record<ChatGroupName, ReactNode> = {
  inProgress: <CircleDotIcon className="text-primary" />,
  unclosed: <CircleParkingIcon className="text-amber-600" />,
  closed: <CircleCheckIcon className="text-emerald-600" />,
  other: <MessagesSquareIcon className="text-muted-foreground" />,
};

const GROUP_TEST_ID: Record<ChatGroupName, string> = {
  inProgress: 'group-in-progress',
  unclosed: 'group-unclosed',
  closed: 'group-closed',
  other: 'group-other',
};

export function ProjectChats(props: {
  projectId: string;
  tasks: SessionSummary[];
  overview: ProjectOverview;
  onError: (e: unknown) => void;
}) {
  const open = useOpenSession();
  const groups = chatGroups(props.tasks, props.overview.groups);
  // 来源那段的名字（“从哪岔出来”“接着哪段学的”用）
  const titles = new Map(props.tasks.map((s) => [s.sessionId, s.title]));
  return (
    <section data-testid="project-chats" className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <h2 className="font-medium">{W.chats}</h2>
        <span className="text-muted-foreground text-sm">{props.tasks.length}</span>
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground ms-auto"
          data-testid="open-project-chat"
          onClick={() => open(props.projectId)}
        >
          <MessageCircleIcon />
          {W.openProjectChat}
        </Button>
      </div>
      <LoadNotice load={props.overview.load} />
      <div data-testid="session-list" className="flex flex-col gap-5">
        {groups.length === 0 && <div className="text-muted-foreground text-sm">{W.noChats}</div>}
        {groups.map((g) => (
          <div key={g.name} data-testid={GROUP_TEST_ID[g.name]} className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2 text-sm [&_svg]:size-4 [&_svg]:self-center">
              {GROUP_ICON[g.name]}
              <h3 className="font-medium">{W.chatGroups[g.name]}</h3>
              <span className="text-muted-foreground">{g.rows.length}</span>
              <span className="text-muted-foreground ms-2 hidden text-xs @lg:inline">
                {W.chatGroupHints[g.name]}
              </span>
            </div>
            <ul className="flex flex-col gap-1.5">
              {g.rows.map((r) => (
                <li
                  key={r.session.sessionId}
                  data-from={r.from}
                  style={r.depth > 0 ? { paddingInlineStart: `${String(r.depth * 1.25)}rem` } : {}}
                >
                  {r.session.kind === 'loop' ? (
                    <LoopRow
                      row={r}
                      titles={titles}
                      overview={props.overview}
                      onError={props.onError}
                    />
                  ) : (
                    <OtherRow row={r} projectId={props.projectId} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

/** 同时开着的太多 / 没学完的攒多了：用日常话提醒一句（只提醒，不拦）。 */
function LoadNotice(props: { load: LoopLoad }) {
  const { load } = props;
  if (!load.heavy && !load.parkingPile) return null;
  return (
    <div
      data-testid="load-notice"
      className="flex flex-col gap-1 rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200"
    >
      {load.heavy && <div>{W.loadHeavy(load.unfinished)}</div>}
      {load.parkingPile && <div>{W.loadPile(load.parked)}</div>}
    </div>
  );
}

/** 来历：缩进在来源下面的只写“岔出去补的 / 接着学的”；来源在别处的写明来自哪段。 */
function FromLine(props: { row: ChatRow; titles: Map<string, string> }) {
  const { row } = props;
  const from = row.session.from;
  if (row.from === undefined || from === undefined) return null;
  const source = props.titles.get(from.loop) ?? W.thatPart;
  return (
    <span className="text-muted-foreground text-xs">
      ↳{' '}
      {row.depth > 0
        ? W.taskFrom[row.from]
        : row.from === 'fork'
          ? W.forkOfLine(source)
          : W.resumeOfLine(source)}
    </span>
  );
}

function LoopRow(props: {
  row: ChatRow;
  titles: Map<string, string>;
  overview: ProjectOverview;
  onError: (e: unknown) => void;
}) {
  const open = useOpenSession();
  const panel = usePanel();
  const [devMode] = useSetting('devMode');
  const goOn = useGoOnWith(props.onError);
  const [continuing, setContinuing] = useState(false);
  const { row } = props;
  const s = row.session;
  const l = row.brief;
  const resumedBy = l?.resumedBy ?? [];
  // 没学完就停下、还没接着学的：可以接着学（开一段新的）
  const canContinue = l?.status === 'unclosed' && resumedBy.length === 0;
  const shelvedNote = l?.shelved !== undefined ? learnerShelveNote(l.shelved.note) : undefined;
  // 停车记录：没学完就停下的都显示；先放一放的显示它放下时记的
  const parking =
    l?.parking !== undefined && (l.status === 'unclosed' || l.shelved !== undefined)
      ? l.parking
      : undefined;
  const phase = row.phase !== undefined && row.phase !== 'active' ? row.phase : undefined;
  return (
    <div className="bg-card hover:border-foreground/20 flex items-stretch rounded-xl border shadow-xs transition-colors">
      <button
        type="button"
        className="flex min-w-0 flex-1 flex-col gap-0.5 px-4 py-2 text-left"
        onClick={() => open(s.sessionId)}
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{s.title}</span>
          {phase !== undefined && (
            <span className="text-muted-foreground text-xs">· {W.phase[phase]}</span>
          )}
          {l?.revisit !== undefined && (
            <Badge tone="accent" title={W.revisitHint[l.revisit]}>
              {W.revisitKind[l.revisit]}
            </Badge>
          )}
          {l?.stageCheck === true && (
            <Badge tone="warn" title={W.practice.stageCheckHint}>
              {W.practice.stageCheck}
            </Badge>
          )}
          <span className="text-muted-foreground ms-auto text-xs tabular-nums">
            {shortTime(l?.endedAt ?? s.openedAt)}
          </span>
        </span>
        <FromLine row={row} titles={props.titles} />
        {l?.waitingFork !== undefined && (
          <span className="text-primary text-xs">
            {W.waitingLine(l.waitingFork.title ?? W.thatPart)}
          </span>
        )}
        {shelvedNote !== undefined && (
          <span className="text-muted-foreground text-xs">
            {W.shelvedNote}：{shelvedNote}
          </span>
        )}
        {parking !== undefined && <ParkingLines parking={parking} />}
        {resumedBy.map((x) => (
          <span key={x.loopSessionId} className="text-primary text-xs">
            {W.resumedByLine(x.title ?? props.titles.get(x.loopSessionId) ?? W.thatPart)}
          </span>
        ))}
        {l?.status === 'in_progress' && l.lastVerdict !== undefined && (
          <span className="text-muted-foreground text-xs">
            {W.lastJudgement(l.lastVerdict.closed)}
          </span>
        )}
      </button>
      {canContinue && (
        <div className="flex items-center border-s px-2">
          <Button
            variant="outline"
            size="xs"
            data-testid="continue-loop"
            disabled={continuing}
            onClick={() => {
              setContinuing(true);
              void goOn(props.overview, s.sessionId).finally(() => setContinuing(false));
            }}
          >
            {continuing ? W.continuing : W.continueLoop}
          </Button>
        </div>
      )}
      {devMode && (
        <button
          type="button"
          title={W.loopBasis}
          aria-label={`${s.title}：${W.loopBasis}`}
          className="text-muted-foreground hover:text-foreground hover:bg-accent/60 flex items-center rounded-e-xl border-s px-3"
          onClick={() => panel.show({ kind: 'loop', loopId: s.sessionId })}
        >
          <ShieldCheckIcon className="size-4" />
        </button>
      )}
    </div>
  );
}

/** 谈话、复盘、写产出：图标 + 名字 + 什么对话。 */
function OtherRow(props: { row: ChatRow; projectId: string }) {
  const open = useOpenSession();
  const reviewIds = useReviewIds(props.projectId);
  const s = props.row.session;
  const review = reviewIds.has(s.sessionId);
  return (
    <button
      type="button"
      className="bg-card hover:border-foreground/20 flex w-full items-center gap-2 rounded-xl border px-4 py-2 text-left text-sm shadow-xs transition-colors"
      onClick={() => open(s.sessionId)}
    >
      {s.kind === 'output' ? (
        <PenLineIcon className="text-muted-foreground size-3.5 shrink-0" />
      ) : review ? (
        <HistoryIcon className="text-muted-foreground size-3.5 shrink-0" />
      ) : (
        <MessagesSquareIcon className="text-muted-foreground size-3.5 shrink-0" />
      )}
      <span className="truncate">{s.title}</span>
      <span className="text-muted-foreground text-xs">
        {review
          ? W.reviewBadge
          : s.kind === 'output'
            ? W.sidebar.chatKind.output
            : W.sidebar.chatKind.talk}
      </span>
      <span className="text-muted-foreground ms-auto text-xs tabular-nums">
        {shortTime(s.openedAt)}
      </span>
    </button>
  );
}

/** 停车记录：缺在哪、打算何时、从哪接上。 */
function ParkingLines(props: { parking: ParkingView }) {
  const p = props.parking;
  return (
    <span
      data-testid="parking-note"
      className="bg-muted/60 mt-1 flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-xs"
    >
      {p.missing.length > 0 && (
        <span>
          <span className="text-muted-foreground">{W.parkingMissing}：</span>
          {p.missing.map((m) => m.text).join('；')}
        </span>
      )}
      <span>
        <span className="text-muted-foreground">{W.parkingWhen}：</span>
        {p.when}
      </span>
      <span>
        <span className="text-muted-foreground">{W.parkingFrom}：</span>
        {p.resumeFrom}
      </span>
    </span>
  );
}
