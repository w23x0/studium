// 左栏纯转换：项目、项目讨论串与未归属项目的随手快问串。
import type { ProjectSummary, SessionSummary } from '../shared/protocol.ts';
import { sessionActivityAt } from '../shared/session-activity.ts';
import type { SidebarRef, SidebarView } from '../shared/sidebar.ts';
import { W } from './wording.ts';

const LISTED = new Set<SessionSummary['kind']>(['main', 'loop']);

export interface ProjectItem {
  kind: 'project';
  id: string;
  title: string;
  lastAt: string;
}

export interface ChatItem {
  kind: 'session';
  id: string;
  title: string;
  chatKind: 'main' | 'loop';
  /** 所属项目 id；未归项目的随手快问串为空串 `""`。 */
  projectId: string;
  projectTitle: string;
  lastAt: string;
  latestRouteNote?: string;
}

export type SidebarItem = ProjectItem | ChatItem;

export interface SidebarData {
  projects: ProjectItem[];
  chats: ChatItem[];
  /** 未归属项目的随手快问串（未置顶、未隐藏）。 */
  quickChats: ChatItem[];
  pinned: SidebarItem[];
  recents: ProjectItem[];
}

export const EMPTY_VIEW: SidebarView = { pinned: [], hidden: [], titles: {} };

const sameRef = (a: SidebarRef, b: SidebarRef) => a.kind === b.kind && a.id === b.id;

function has(list: readonly SidebarRef[], kind: SidebarRef['kind'], id: string): boolean {
  return list.some((r) => sameRef(r, { kind, id }));
}

export function projectOfSession(
  s: SessionSummary,
  byId: ReadonlyMap<string, SessionSummary>,
): string | undefined {
  let cur: SessionSummary | undefined = s;
  for (let i = 0; i < 8 && cur !== undefined; i++) {
    if (cur.kind === 'main') return cur.sessionId;
    const nextId: string | undefined = cur.projectId ?? cur.parent;
    cur = nextId !== undefined ? byId.get(nextId) : undefined;
  }
  return undefined;
}

export function withTitles(
  sessions: readonly SessionSummary[],
  titles: Readonly<Record<string, string>>,
): SessionSummary[] {
  return sessions.map((s) => {
    const t = titles[s.sessionId];
    return t !== undefined && s.kind !== 'main' ? { ...s, title: t } : s;
  });
}

export function buildSidebar(input: {
  projects: readonly ProjectSummary[];
  sessions: readonly SessionSummary[];
  view: SidebarView;
  activity?: Readonly<Record<string, string>>;
}): SidebarData {
  const { view } = input;
  const activity = input.activity ?? {};
  const byId = new Map(input.sessions.map((s) => [s.sessionId, s]));
  const projectTitle = new Map(input.projects.map((p) => [p.mainSessionId, p.title]));

  const chats: ChatItem[] = [];
  const projectLast = new Map<string, string>();
  for (const s of input.sessions) {
    if (!LISTED.has(s.kind)) continue;
    const pid = projectOfSession(s, byId);
    const last = sessionActivityAt(s, activity);
    if (pid !== undefined && projectTitle.has(pid)) {
      if ((projectLast.get(pid) ?? '') < last) projectLast.set(pid, last);
      if (has(view.hidden, 'project', pid) || has(view.hidden, 'session', s.sessionId)) continue;
      chats.push({
        kind: 'session',
        id: s.sessionId,
        title: view.titles[s.sessionId] ?? (s.kind === 'main' ? '' : s.title),
        chatKind: s.kind as ChatItem['chatKind'],
        projectId: pid,
        projectTitle: projectTitle.get(pid) ?? '',
        lastAt: last,
        ...(s.latestRouteNote !== undefined ? { latestRouteNote: s.latestRouteNote } : {}),
      });
    } else if (s.kind === 'loop' && s.projectId === undefined && s.parent === undefined) {
      if (has(view.hidden, 'session', s.sessionId)) continue;
      chats.push({
        kind: 'session',
        id: s.sessionId,
        title: view.titles[s.sessionId] ?? s.title,
        chatKind: 'loop',
        projectId: '',
        projectTitle: '随手快问',
        lastAt: last,
        ...(s.latestRouteNote !== undefined ? { latestRouteNote: s.latestRouteNote } : {}),
      });
    }
  }
  chats.sort((a, b) => b.lastAt.localeCompare(a.lastAt));

  const projects: ProjectItem[] = input.projects
    .filter((p) => !has(view.hidden, 'project', p.mainSessionId))
    .map((p) => ({
      kind: 'project' as const,
      id: p.mainSessionId,
      title: p.title,
      lastAt: projectLast.get(p.mainSessionId) ?? '',
    }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));

  const pinned: SidebarItem[] = [];
  for (const r of view.pinned) {
    const item =
      r.kind === 'project' ? projects.find((p) => p.id === r.id) : chats.find((c) => c.id === r.id);
    if (item !== undefined) pinned.push(item);
  }
  const recents = projects.filter((p) => !has(view.pinned, 'project', p.id));
  const quickChats = chats.filter((c) => c.projectId === '' && !has(view.pinned, 'session', c.id));
  return { projects, chats, quickChats, pinned, recents };
}

export function searchSidebar(
  q: string,
  data: Pick<SidebarData, 'projects' | 'chats'>,
  mainChatName: string,
): { projects: ProjectItem[]; chats: ChatItem[] } {
  const needle = q.trim().toLowerCase();
  if (needle === '') return { projects: data.projects, chats: data.chats };
  const hit = (s: string) => s.toLowerCase().includes(needle);
  return {
    projects: data.projects.filter((p) => hit(p.title)),
    chats: data.chats.filter((c) =>
      c.title !== '' ? hit(c.title) : hit(mainChatName) || hit(c.projectTitle),
    ),
  };
}

export function isPinned(view: SidebarView, ref: SidebarRef): boolean {
  return view.pinned.some((r) => sameRef(r, ref));
}

export function chatTitle(c: ChatItem): string {
  if (c.title !== '') return c.title;
  return c.chatKind === 'main' && c.projectTitle !== '' ? c.projectTitle : W.projectHome;
}

export function chatSub(c: ChatItem): string {
  return c.chatKind === 'main' ? W.projectHome : c.projectTitle || '随手快问';
}
