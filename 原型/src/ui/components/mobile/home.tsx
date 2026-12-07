// 手机版的“对话”标签：置顶 · 在跑 · 最近（各项目主页、讨论串与随手快问） · 历史归档。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDownIcon,
  FilesIcon,
  LoaderIcon,
  MessageCirclePlusIcon,
  PinIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import { api } from '../../api.ts';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { ProjectSummary, SessionSummary } from '../../../shared/protocol.ts';
import type { SidebarActionRequest, SidebarView } from '../../../shared/sidebar.ts';
import { useRunning } from '../../hooks/use-running.ts';
import { useActivity } from '../../hooks/use-sidebar.ts';
import { relativeTime } from '../../relative-time.ts';
import { buildSidebar, chatTitle, isPinned, type ChatItem } from '../../sidebar-model.ts';
import { W } from '../../wording.ts';
import { SearchDialog } from '../sidebar/search-dialog.tsx';
import { chatActions, projectActions } from '../sidebar/sidebar.tsx';
import { RowMenu } from '../sidebar/sidebar-row.tsx';
import { useLongPress } from './long-press.ts';
import { LargeTitle, RoundButton } from './mobile-header.tsx';
import { ProjectMonogram } from './monogram.tsx';

const M = W.mobile;
const FILTER_KEY = 'studium-mobile-filter';
let savedScroll = 0;
let savedShowEnded = false;

export interface MobileHomeProps {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  view: SidebarView;
  onAct: (req: SidebarActionRequest) => void;
  onOpenChat: (id: string) => void;
  onOpenProject: (id: string) => void;
  onOpenPage: (projectId: string, page: 'materials' | 'instructions') => void;
  onThreadDeleted: (id: string) => void;
  onError: (e: unknown) => void;
}

function readFilter(): string {
  try {
    return localStorage.getItem(FILTER_KEY) ?? '';
  } catch {
    return '';
  }
}

export function MobileHome(props: MobileHomeProps) {
  const [searching, setSearching] = useState(false);
  const [showEnded, setShowEndedState] = useState(savedShowEnded);
  const setShowEnded = (v: boolean) => {
    savedShowEnded = v;
    setShowEndedState(v);
  };
  const [filter, setFilterState] = useState(readFilter);
  const setFilter = (id: string) => {
    setFilterState(id);
    localStorage.setItem(FILTER_KEY, id);
  };
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const activity = useActivity();
  const running = useRunning();
  const data = useMemo(
    () =>
      buildSidebar({
        projects: props.projects,
        sessions: props.sessions,
        view: props.view,
        activity,
      }),
    [props.projects, props.sessions, props.view, activity],
  );
  const ended = useMemo(
    () => new Set(props.sessions.filter((s) => s.mark !== undefined).map((s) => s.sessionId)),
    [props.sessions],
  );
  const project = data.projects.find((p) => p.id === filter);
  const scope = project?.id;

  const groups = useMemo(() => {
    const inScope = (c: ChatItem) => scope === undefined || c.projectId === scope;
    const mainOf = (pid: string) =>
      data.chats.find((c) => c.chatKind === 'main' && c.projectId === pid);
    const pinned: ChatItem[] = [];
    for (const it of data.pinned) {
      const c = it.kind === 'project' ? mainOf(it.id) : it;
      if (c !== undefined && inScope(c)) pinned.push(c);
    }
    const taken = new Set(pinned.map((c) => c.id));
    const rest = data.chats.filter((c) => inScope(c) && !taken.has(c.id));
    return {
      pinned,
      running: rest.filter((c) => running[c.id] === true),
      recent: rest.filter((c) => running[c.id] !== true && !ended.has(c.id)),
      ended: rest.filter((c) => running[c.id] !== true && ended.has(c.id)),
    };
  }, [data, scope, running, ended]);

  const rowCtx: RowCtx = { ...props, running, ended };
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current !== null) scroller.current.scrollTop = savedScroll;
  }, []);
  const empty =
    groups.pinned.length + groups.running.length + groups.recent.length + groups.ended.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mobile-home">
      <LargeTitle
        title="Studium"
        right={
          <RoundButton label={M.search} testId="mobile-search" onClick={() => setSearching(true)}>
            <SearchIcon />
          </RoundButton>
        }
      >
        <div className="mt-3 flex gap-2">
          <Menu>
            <MenuTrigger
              data-testid="mobile-filter"
              aria-label={M.filter}
              className="m-float text-foreground/80 data-popup-open:text-foreground flex h-9 max-w-full min-w-0 items-center gap-1.5 rounded-full ps-4 pe-3 text-[0.9375rem] leading-none"
            >
              <span className="truncate">{project?.title ?? M.allProjects}</span>
              <ChevronDownIcon className="text-muted-foreground size-4 shrink-0" />
            </MenuTrigger>
            <MenuContent align="start" side="bottom" className="max-w-[min(20rem,90vw)] min-w-52">
              <MenuRadioGroup value={scope ?? ''} onValueChange={(v) => setFilter(v as string)}>
                <MenuRadioItem value="">{M.allProjects}</MenuRadioItem>
                {data.projects.map((p) => (
                  <MenuRadioItem key={p.id} value={p.id}>
                    <span className="truncate">{p.title}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
          <button
            type="button"
            data-testid="mobile-quick-ask"
            className="m-float text-foreground/85 flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[0.9375rem] leading-none"
            onClick={() => {
              api
                .createThread({})
                .then((r) => props.onOpenChat(r.session.sessionId))
                .catch(props.onError);
            }}
          >
            <MessageCirclePlusIcon className="size-4 shrink-0" />
            <span>{W.quickAsk}</span>
          </button>
        </div>
      </LargeTitle>

      <div
        ref={scroller}
        onScroll={(e) => {
          savedScroll = e.currentTarget.scrollTop;
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(var(--tabbar-height)+max(var(--safe-bottom),0.75rem)+1.5rem)]"
      >
        {empty ? (
          <p className="text-muted-foreground px-6 pt-16 text-center text-[0.9375rem]">
            {scope === undefined ? M.empty : M.emptyFiltered}
          </p>
        ) : (
          <>
            {groups.pinned.length > 0 && (
              <Section label={M.pinned} testId="mobile-pinned">
                {groups.pinned.map((c) => (
                  <Row key={c.id} item={c} ctx={rowCtx} pinned />
                ))}
              </Section>
            )}
            {groups.running.length > 0 && (
              <Section label={M.running} testId="mobile-running">
                {groups.running.map((c) => (
                  <Row key={c.id} item={c} ctx={rowCtx} />
                ))}
              </Section>
            )}
            {groups.recent.length > 0 && (
              <Section label={M.recent} testId="mobile-recent">
                {groups.recent.map((c) => (
                  <Row key={c.id} item={c} ctx={rowCtx} />
                ))}
              </Section>
            )}
            {groups.ended.length > 0 && (
              <Section
                label={M.ended(groups.ended.length)}
                testId="mobile-ended"
                open={showEnded}
                onToggle={() => setShowEnded(!showEnded)}
              >
                {groups.ended.map((c) => (
                  <Row key={c.id} item={c} ctx={rowCtx} />
                ))}
              </Section>
            )}
            <p className="text-muted-foreground/70 px-6 pt-6 text-center text-xs">{M.longPress}</p>
          </>
        )}
      </div>

      {searching && (
        <SearchDialog
          data={data}
          projectId={scope}
          onClose={() => setSearching(false)}
          onOpenProject={(id) => {
            setSearching(false);
            props.onOpenProject(id);
          }}
          onOpenChat={(id) => {
            setSearching(false);
            props.onOpenChat(id);
          }}
        />
      )}
    </div>
  );
}

function Section(props: {
  label: string;
  testId: string;
  children: ReactNode;
  open?: boolean;
  onToggle?: () => void;
}) {
  const collapsible = props.onToggle !== undefined;
  const open = props.open ?? true;
  const head = (
    <>
      <span className="text-muted-foreground shrink-0 text-sm">{props.label}</span>
      <span className="bg-border h-px flex-1" />
      {collapsible && (
        <ChevronDownIcon
          className={cn(
            'text-muted-foreground size-4.5 transition-transform',
            open && 'rotate-180',
          )}
        />
      )}
    </>
  );
  return (
    <section className="pt-4">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          data-testid={`${props.testId}-toggle`}
          className="flex h-9 w-full items-center gap-3 px-5 text-left"
          onClick={props.onToggle}
        >
          {head}
        </button>
      ) : (
        <div className="flex h-9 items-center gap-3 px-5">{head}</div>
      )}
      {open && (
        <ul data-testid={props.testId} className="flex flex-col">
          {props.children}
        </ul>
      )}
    </section>
  );
}

interface RowCtx extends MobileHomeProps {
  running: Readonly<Record<string, true>>;
  ended: ReadonlySet<string>;
}

function Row(props: { item: ChatItem; ctx: RowCtx; pinned?: boolean }) {
  const { item, ctx } = props;
  const isMain = item.chatKind === 'main';
  const isEnded = ctx.ended.has(item.id);
  const isRunning = ctx.running[item.id] === true;
  const actions = isMain
    ? projectActions({ id: item.projectId, title: item.projectTitle }, ctx)
    : chatActions(item, ctx);
  const title = isMain ? item.projectTitle || W.projectHome : chatTitle(item);
  const sub = isMain ? W.projectHome : item.projectTitle || W.quickAsk;
  const pinned =
    props.pinned === true ||
    isPinned(
      ctx.view,
      isMain ? { kind: 'project', id: item.projectId } : { kind: 'session', id: item.id },
    );
  return (
    <RowMenu
      actions={actions}
      label={title}
      triggerClassName="pointer-events-none opacity-0! pointer-coarse:opacity-0!"
      items={
        isMain ? (
          <>
            <MenuItem onClick={() => ctx.onOpenPage(item.projectId, 'materials')}>
              <FilesIcon />
              资料
            </MenuItem>
            <MenuItem onClick={() => ctx.onOpenPage(item.projectId, 'instructions')}>
              <SlidersHorizontalIcon />
              长期说明
            </MenuItem>
          </>
        ) : undefined
      }
    >
      {({ openMenu, menuOpen, trigger }) => (
        <RowBody
          title={title}
          sub={sub}
          at={item.lastAt}
          projectId={item.projectId || item.id}
          projectTitle={item.projectTitle || W.quickAsk}
          running={isRunning}
          dim={isEnded}
          pinned={pinned}
          pressed={menuOpen}
          onOpen={() => (isMain ? ctx.onOpenProject(item.projectId) : ctx.onOpenChat(item.id))}
          onMenu={openMenu}
          trigger={trigger}
        />
      )}
    </RowMenu>
  );
}

function RowBody(props: {
  title: string;
  sub: string;
  at: string;
  projectId: string;
  projectTitle: string;
  running: boolean;
  dim: boolean;
  pinned: boolean;
  pressed: boolean;
  onOpen: () => void;
  onMenu: () => void;
  trigger: ReactNode;
}) {
  const press = useLongPress(props.onMenu);
  return (
    <li className="relative list-none">
      <button
        type="button"
        data-testid="mobile-row"
        className={cn(
          'flex w-full items-start gap-3 px-5 py-2.5 text-left select-none [-webkit-touch-callout:none] active:bg-accent',
          props.pressed && 'bg-accent',
        )}
        onPointerDown={press.onPointerDown}
        onPointerMove={press.onPointerMove}
        onPointerUp={press.onPointerUp}
        onPointerCancel={press.onPointerCancel}
        onTouchEnd={press.onTouchEnd}
        onContextMenu={press.onContextMenu}
        onClick={() => {
          if (!press.wasLongPress()) props.onOpen();
        }}
      >
        <ProjectMonogram
          id={props.projectId}
          title={props.projectTitle}
          className="mt-px size-[1.375rem] rounded-[0.3125rem] text-[0.625rem]"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-base leading-[1.4375rem]',
                props.dim ? 'text-foreground/55' : 'text-foreground font-medium',
              )}
            >
              {props.title}
            </span>
            <span
              className={cn(
                'flex shrink-0 items-center gap-1 text-[0.8125rem] tabular-nums',
                props.running ? 'text-info-foreground' : 'text-muted-foreground',
              )}
            >
              {props.running && <LoaderIcon className="size-3.5 animate-spin" />}
              {relativeTime(props.at)}
            </span>
          </span>
          <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-1 text-[0.8125rem] leading-[1.0625rem]">
            {props.pinned && <PinIcon className="size-3 shrink-0" />}
            <span className="truncate">{props.sub}</span>
          </span>
        </span>
      </button>
      <span className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2">
        {props.trigger}
      </span>
    </li>
  );
}
