// 左栏（照 T3 Code 的左栏）：顶上品牌名与搜索、新建项目、收起；中间是项目，一个项目一个可折叠的文件夹，
// 里面是项目对话与讨论串（开着的在前，已结束的收在“已结束”下面）；底部设置与用量。
// 点文件夹的头只折叠 / 展开；点里面的行打开那个对话。项目和讨论串各有“⋯”菜单。
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ChevronRightIcon,
  FilesIcon,
  FoldersIcon,
  LoaderIcon,
  PanelLeftCloseIcon,
  PinIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  CheckIcon,
} from 'lucide-react';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { MenuItem } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { ProjectSummary, SessionSummary } from '../../../shared/protocol.ts';
import type { WorkspacePageTarget } from '../../../shared/protocol-workspace.ts';
import type { SidebarActionRequest, SidebarView } from '../../../shared/sidebar.ts';
import { api } from '../../api.ts';
import { useRunning } from '../../hooks/use-running.ts';
import { useActivity } from '../../hooks/use-sidebar.ts';
import { relativeTime } from '../../relative-time.ts';
import type { Route } from '../../route.ts';
import {
  buildSidebar,
  chatTitle,
  isPinned,
  type ChatItem,
  type ProjectItem,
  type SidebarItem,
} from '../../sidebar-model.ts';
import { W } from '../../wording.ts';
import { AccountMenu } from './account-menu.tsx';
import { SearchDialog } from './search-dialog.tsx';
import { RowMenu, type RowActions } from './sidebar-row.tsx';

const S = W.sidebar;
const T = W.threads;

/** 中间正在看的东西（左栏据此标出当前那一行）。 */
export interface SidebarActive {
  page: Route['page'];
  projectId?: string | undefined;
  current?: string | undefined;
}

export interface SidebarProps {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  view: SidebarView;
  active: SidebarActive;
  onAct: (req: SidebarActionRequest) => void;
  onOpenProject: (id: string) => void;
  onOpenChat: (id: string, target?: WorkspacePageTarget) => void;
  onOpenProjects: () => void;
  onNewProject: () => void;
  onOpenPage: (projectId: string, page: 'materials' | 'instructions') => void;
  /** 讨论串删掉之后（正开着的那个被删了要回项目对话、列表要刷新）。 */
  onThreadDeleted: (id: string) => void;
  onError: (e: unknown) => void;
  /** 给了就有收起按钮（窄屏抽屉里不给）。 */
  onCollapse?: () => void;
}

export function Sidebar(props: SidebarProps) {
  const [searching, setSearching] = useState(false);
  // 行尾的相对时间每分钟重算一次（闲着不动时“刚刚”也会变成“3 分钟”）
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
  const ctx: RowContext = { ...props, running, ended, chats: data.chats };

  return (
    <aside
      data-testid="sidebar"
      className="bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) shrink-0 flex-col border-e"
    >
      <div className="flex h-(--topbar-height) shrink-0 items-center gap-1 ps-4 pe-2">
        <span className="text-[0.9375rem] font-semibold tracking-tight">Studium</span>
        <div className="ms-auto flex items-center gap-0.5">
          <TooltipIconButton
            tooltip={S.search}
            data-testid="sidebar-search"
            onClick={() => setSearching(true)}
          >
            <SearchIcon />
          </TooltipIconButton>
          <TooltipIconButton
            tooltip={S.newProjectLong}
            data-testid="sidebar-new"
            onClick={props.onNewProject}
          >
            <SquarePenIcon />
          </TooltipIconButton>
          {props.onCollapse !== undefined && (
            <TooltipIconButton
              tooltip={S.collapse}
              data-testid="sidebar-toggle"
              onClick={props.onCollapse}
            >
              <PanelLeftCloseIcon />
            </TooltipIconButton>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pt-1 pb-3">
        {data.pinned.length > 0 && (
          <Group label={S.pinned} testId="sidebar-pinned">
            {data.pinned.map((it) =>
              it.kind === 'project' ? (
                <ProjectFolder key={`p:${it.id}`} item={it} ctx={ctx} />
              ) : (
                <ThreadRow key={`s:${it.id}`} item={it} ctx={ctx} showProject />
              ),
            )}
          </Group>
        )}
        <Group
          label={S.projects}
          testId="sidebar-recents"
          action={
            <TooltipIconButton
              tooltip={S.allProjects}
              size="icon-xs"
              data-testid="sidebar-projects"
              className={cn(props.active.page === 'projects' && 'bg-accent text-foreground')}
              onClick={props.onOpenProjects}
            >
              <FoldersIcon />
            </TooltipIconButton>
          }
        >
          {data.recents.length === 0 && data.pinned.length === 0 && (
            <p className="text-muted-foreground px-2.5 py-1 text-xs">{S.noRecents}</p>
          )}
          {data.recents.map((p) => (
            <ProjectFolder key={p.id} item={p} ctx={ctx} />
          ))}
        </Group>
      </div>

      <div className="flex shrink-0 flex-col gap-0.5 border-t px-2 py-2">
        <AccountMenu projectId={props.active.projectId} onOpenChat={props.onOpenChat} />
      </div>
      {searching && (
        <SearchDialog
          data={data}
          projectId={props.active.projectId}
          onClose={() => setSearching(false)}
          onOpenProject={(id) => {
            setSearching(false);
            props.onOpenProject(id);
          }}
          onOpenChat={(id, target) => {
            setSearching(false);
            props.onOpenChat(id, target);
          }}
        />
      )}
    </aside>
  );
}

interface RowContext extends SidebarProps {
  running: Readonly<Record<string, true>>;
  ended: ReadonlySet<string>;
  chats: ChatItem[];
}

function Group(props: { label: string; testId: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="flex h-7 items-center ps-2.5 pe-1">
        <span className="text-muted-foreground text-xs font-medium">{props.label}</span>
        <span className="ms-auto">{props.action}</span>
      </div>
      <ul data-testid={props.testId} className="flex flex-col gap-px">
        {props.children}
      </ul>
    </section>
  );
}

// ───────────── 文件夹展开没有（只存在这台浏览器里）─────────────

const FOLDERS_KEY = 'studium-sidebar-folders';
const folderListeners = new Set<() => void>();
let foldersCache: { raw: string | null; value: Record<string, boolean> } | undefined;

function readFolders(): Record<string, boolean> {
  const raw = localStorage.getItem(FOLDERS_KEY);
  if (foldersCache?.raw === raw) return foldersCache.value;
  let value: Record<string, boolean> = {};
  try {
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object') value = parsed as Record<string, boolean>;
  } catch (e) {
    // 存坏了就当没存过：只是折叠状态，丢了无妨，记一笔方便查
    console.warn('左栏折叠状态读不出来，已忽略：', e);
  }
  foldersCache = { raw, value };
  return value;
}

function subscribeFolders(fn: () => void): () => void {
  folderListeners.add(fn);
  return () => folderListeners.delete(fn);
}

function useFolderOpen(id: string, fallback: boolean): [boolean, (open: boolean) => void] {
  const folders = useSyncExternalStore(subscribeFolders, readFolders);
  const set = (open: boolean) => {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify({ ...readFolders(), [id]: open }));
    for (const fn of folderListeners) fn();
  };
  return [folders[id] ?? fallback, set];
}

// ───────────── 一个项目 ─────────────

/** 行菜单要的那几样（左栏与手机版的对话列表共用）。 */
export type RowActionContext = Pick<SidebarProps, 'view' | 'onAct' | 'onThreadDeleted'>;

export function projectActions(
  item: Pick<ProjectItem, 'id' | 'title'>,
  ctx: RowActionContext,
): RowActions {
  return {
    pinned: isPinned(ctx.view, { kind: 'project', id: item.id }),
    currentTitle: item.title,
    removeHint: S.removeProjectHint,
    onAct: (action, title) =>
      ctx.onAct({
        kind: 'project',
        id: item.id,
        action,
        ...(title !== undefined ? { title } : {}),
      }),
  };
}

/** 项目名的第一个字，放在小方块里当图标（T3 Code 用项目的 favicon，这里没有）。 */
function Monogram(props: { title: string; active: boolean }) {
  const ch = Array.from(props.title.trim())[0] ?? '·';
  return (
    <span
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[0.3rem] text-[0.625rem] leading-none font-semibold',
        props.active ? 'bg-primary text-primary-foreground' : 'bg-foreground/10 text-foreground/70',
      )}
    >
      {ch}
    </span>
  );
}

function ProjectFolder(props: { item: ProjectItem; ctx: RowContext }) {
  const { item, ctx } = props;
  const isCurrent = ctx.active.projectId === item.id && ctx.active.page !== 'projects';
  const [open, setOpen] = useFolderOpen(item.id, isCurrent);
  const [showEnded, setShowEnded] = useState(false);
  // 置顶的讨论串已在上面的置顶区，文件夹里不再列一遍（免得同一个对话两行同时高亮）
  const threads = ctx.chats.filter(
    (c) =>
      c.projectId === item.id &&
      c.chatKind === 'loop' &&
      !isPinned(ctx.view, { kind: 'session', id: c.id }),
  );
  const main = ctx.chats.find((c) => c.projectId === item.id && c.chatKind === 'main');
  const openThreads = threads.filter((t) => !ctx.ended.has(t.id));
  const endedThreads = threads.filter((t) => ctx.ended.has(t.id));
  // 正打开的是已结束的那条：自动展开“已结束”，左栏里能看到当前在哪
  const endedShown =
    showEnded ||
    endedThreads.some((t) => ctx.active.page === 'chat' && ctx.active.current === t.id);
  const busy = threads.some((t) => ctx.running[t.id]) || ctx.running[item.id] === true;
  return (
    <li data-testid="sidebar-project" className="mt-1 list-none first:mt-0">
      <RowMenu
        actions={projectActions(item, ctx)}
        label={item.title}
        items={
          <>
            <MenuItem onClick={() => ctx.onOpenPage(item.id, 'materials')}>
              <FilesIcon />
              资料
            </MenuItem>
            <MenuItem onClick={() => ctx.onOpenPage(item.id, 'instructions')}>
              <SlidersHorizontalIcon />
              项目说明
            </MenuItem>
          </>
        }
      >
        {({ openMenu, menuOpen, trigger }) => (
          <div
            className={cn(
              'group/row hover:bg-sidebar-row-hover relative flex h-8 items-center rounded-(--control-radius) pe-1',
              menuOpen && 'bg-sidebar-row-hover',
            )}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu();
            }}
          >
            <button
              type="button"
              aria-expanded={open}
              data-testid="project-folder"
              className="flex h-full min-w-0 flex-1 items-center gap-2 ps-2 text-left outline-none"
              onClick={() => setOpen(!open)}
            >
              <ChevronRightIcon
                className={cn(
                  'text-muted-foreground/70 size-3.5 shrink-0 transition-transform duration-150',
                  open && 'rotate-90',
                )}
              />
              <Monogram title={item.title} active={isCurrent} />
              <span className="text-sidebar-foreground/90 min-w-0 flex-1 truncate text-sm font-medium">
                {item.title}
              </span>
              {busy && <LoaderIcon className="text-muted-foreground size-3.5 animate-spin" />}
            </button>
            {trigger}
          </div>
        )}
      </RowMenu>
      {open && (
        <ul className="mt-px flex flex-col gap-px">
          <ChatRow
            title={W.projectChat}
            at={main?.lastAt ?? item.lastAt}
            active={ctx.active.page === 'chat' && ctx.active.current === item.id}
            running={ctx.running[item.id] === true}
            onClick={() => ctx.onOpenProject(item.id)}
            testId="sidebar-main-chat"
          />
          {openThreads.map((t) => (
            <ThreadRow key={t.id} item={t} ctx={ctx} />
          ))}
          {endedThreads.length > 0 && (
            <li className="list-none">
              <button
                type="button"
                aria-expanded={endedShown}
                data-testid="sidebar-ended-toggle"
                className="text-muted-foreground hover:text-foreground flex h-7 w-full items-center gap-1 rounded-md ps-9 text-xs"
                onClick={() => setShowEnded(!endedShown)}
              >
                {T.ended} · {endedThreads.length}
                <ChevronRightIcon
                  className={cn('size-3 transition-transform', endedShown && 'rotate-90')}
                />
              </button>
            </li>
          )}
          {endedShown && endedThreads.map((t) => <ThreadRow key={t.id} item={t} ctx={ctx} />)}
        </ul>
      )}
    </li>
  );
}

// ───────────── 对话行 ─────────────

function ChatRow(props: {
  title: string;
  at: string;
  active: boolean;
  running: boolean;
  dim?: boolean;
  pinned?: boolean;
  sub?: string;
  onClick: () => void;
  testId?: string;
  trigger?: ReactNode;
  menuOpen?: boolean;
  onContextMenu?: () => void;
  indent?: boolean;
}) {
  return (
    <li className="list-none">
      <div
        className={cn(
          'group/row relative flex h-8 items-center rounded-(--control-radius) pe-1',
          props.active
            ? 'bg-sidebar-row-active light:ring-sidebar-border/70 light:ring-1 light:ring-inset'
            : props.menuOpen === true
              ? 'bg-sidebar-row-hover'
              : 'hover:bg-sidebar-row-hover',
        )}
        onContextMenu={(e) => {
          if (props.onContextMenu === undefined) return;
          e.preventDefault();
          props.onContextMenu();
        }}
      >
        <button
          type="button"
          data-testid={props.testId}
          aria-current={props.active ? 'page' : undefined}
          className={cn(
            'flex h-full min-w-0 flex-1 items-center gap-2 text-left outline-none',
            props.indent === false ? 'ps-2.5' : 'ps-9',
          )}
          onClick={props.onClick}
        >
          {props.pinned === true && (
            <PinIcon className="text-muted-foreground/65 size-3 shrink-0" />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              className={cn(
                'truncate text-sm',
                props.active
                  ? 'text-sidebar-foreground font-medium'
                  : props.dim === true
                    ? 'text-sidebar-foreground/60'
                    : 'text-sidebar-foreground/85',
              )}
            >
              {props.title}
            </span>
          </span>
          {props.sub !== undefined && (
            <span className="text-muted-foreground max-w-20 shrink-0 truncate text-xs">
              {props.sub}
            </span>
          )}
          <span
            className={cn(
              'text-muted-foreground flex min-w-8 shrink-0 justify-end text-xs tabular-nums transition-opacity',
              props.trigger !== undefined &&
                'group-focus-within/row:opacity-0 group-hover/row:opacity-0 pointer-coarse:opacity-100!',
              props.menuOpen === true && 'opacity-0',
            )}
          >
            {props.running ? (
              <span className="text-info-foreground flex items-center gap-1">
                <LoaderIcon className="size-3 animate-spin" />
              </span>
            ) : (
              relativeTime(props.at)
            )}
          </span>
        </button>
        {props.trigger !== undefined && (
          // 悬停或用键盘移到这一行时盖在时间上；触屏没有悬停，排在时间后面一直显示
          <span
            className={cn(
              'pointer-coarse:static pointer-coarse:opacity-100 absolute inset-y-0 end-1 flex items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100',
              props.menuOpen === true && 'opacity-100',
            )}
          >
            {props.trigger}
          </span>
        )}
      </div>
    </li>
  );
}

/** 对话行的菜单：重命名、置顶、删除（讨论串真删，删前确认）。 */
export function chatActions(item: ChatItem, ctx: RowActionContext): RowActions {
  return {
    pinned: isPinned(ctx.view, { kind: 'session', id: item.id }),
    currentTitle: chatTitle(item),
    removeHint: S.removeChatHint,
    onAct: (action, title) =>
      ctx.onAct({
        kind: 'session',
        id: item.id,
        action,
        ...(title !== undefined ? { title } : {}),
      }),
    ...(item.chatKind === 'loop'
      ? {
          remove: {
            title: T.deleteTitle,
            hint: T.deleteHint(chatTitle(item)),
            go: T.deleteGo,
            run: async () => {
              await api.deleteThread(item.id);
              ctx.onThreadDeleted(item.id);
            },
          },
        }
      : {}),
  };
}

function ThreadRow(props: { item: SidebarItem; ctx: RowContext; showProject?: boolean }) {
  const { item, ctx } = props;
  if (item.kind !== 'session') return null;
  const isEnded = ctx.ended.has(item.id);
  const pinned = isPinned(ctx.view, { kind: 'session', id: item.id });
  const actions = chatActions(item, ctx);
  const isMain = item.chatKind === 'main';
  return (
    <RowMenu
      actions={actions}
      label={chatTitle(item)}
      triggerClassName="opacity-100"
      items={
        item.chatKind === 'loop' && !isEnded ? (
          <MenuItem
            data-testid="end-thread"
            onClick={() => {
              api.endThread(item.id).catch(ctx.onError);
            }}
          >
            <CheckIcon />
            {T.end}
          </MenuItem>
        ) : undefined
      }
    >
      {({ openMenu, menuOpen, trigger }) => (
        <ChatRow
          title={isMain ? W.projectChat : chatTitle(item)}
          at={item.lastAt}
          active={ctx.active.page === 'chat' && ctx.active.current === item.id}
          running={ctx.running[item.id] === true}
          dim={isEnded}
          pinned={pinned && props.showProject !== true}
          {...(props.showProject === true ? { sub: item.projectTitle, indent: false } : {})}
          onClick={() => ctx.onOpenChat(item.id)}
          testId="sidebar-chat"
          trigger={trigger}
          menuOpen={menuOpen}
          onContextMenu={openMenu}
        />
      )}
    </RowMenu>
  );
}
