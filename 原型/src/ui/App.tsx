// 外壳（照 T3 Code）：左栏（项目文件夹，里面是项目对话与讨论串）· 中间一页（全部项目 / 新建项目 / 某个对话 / 资料 / 项目说明）·
// 右边临时打开的依据面板。现在在哪写进地址（#/…），刷新、后退回原处（界面说明 §1.1、§1.5）。
// 手机（窄屏）是另一套（§4，照 T3 Code 手机 App）：没有左栏，底部三个标签（对话列表、用量、设置），进了对话一层层推进、左上角返回；面板盖满全屏。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { ProjectSummary, SessionSummary } from '../shared/protocol.ts';
import type { WorkspacePageTarget } from '../shared/protocol-workspace.ts';
import { sessionActivityAt } from '../shared/session-activity.ts';
import { api, subscribeResync } from './api.ts';
import { Conversation } from './components/conversation.tsx';
import { EvidencePanel } from './components/evidence/panel.tsx';
import { LearnPage } from './components/learn/learn-page.tsx';
import { NewProject } from './components/sidebar/new-project.tsx';
import { Sidebar } from './components/sidebar/sidebar.tsx';
import { ProjectsPage } from './components/sidebar/projects-page.tsx';
import { TopBar } from './components/top-bar.tsx';
import { ProjectActions } from './components/project-actions.tsx';
import { useActivity, useSidebarView } from './hooks/use-sidebar.ts';
import { useSetting } from './settings.ts';
import { useRunning } from './hooks/use-running.ts';
import { LayoutContext, isNarrow, useNarrow } from './layout.ts';
import { MobileHome } from './components/mobile/home.tsx';
import { SettingsTab } from './components/mobile/settings-tab.tsx';
import { AppearancePage } from './components/mobile/appearance-page.tsx';
import { TabBar } from './components/mobile/tab-bar.tsx';
import { UsageTab } from './components/mobile/usage-tab.tsx';
import { buildSidebar, withTitles } from './sidebar-model.ts';
import { threadStatus } from './threads-model.ts';
import { OpenSessionContext } from './open-session.ts';
import { PanelContext, ProjectContext, type PanelApi, type PanelTarget } from './panel.ts';
import { formatRoute, parseRoute, sameRoute, type Route } from './route.ts';
import { W } from './wording.ts';
import { ProjectMaterialsPage } from './components/project/materials-page.tsx';
import { ProjectInstructionsPage } from './components/project/instructions-page.tsx';

/** 这些记录到了要重读会话列表：新开对话、项目名，以及会改讨论串分组的（见派生层 markOf）。 */
const REFRESH_ON = new Set<string>([
  'session_opened',
  'project_title',
  'thread_closed',
  'thread_reopened',
  'thread_title',
  'thread_deleted',
]);

/** 右侧面板：开着时显示栈顶，面板里点开的东西压栈、可返回。 */
interface PanelState {
  open: boolean;
  stack: PanelTarget[];
}

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [rawSessions, setSessions] = useState<SessionSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** 中间显示什么；地址里有就照地址（刷新回原处），没有等项目读回来再定。 */
  const [route, setRoute] = useState<Route | undefined>(() => parseRoute(window.location.hash));
  const [panel, setPanel] = useState<PanelState>({ open: false, stack: [] });
  const [error, setError] = useState<string | undefined>();
  const [pageReveal, setPageReveal] = useState<
    (WorkspacePageTarget & { sessionId: string; request: number }) | undefined
  >();
  const revealRequest = useRef(0);
  const narrow = useNarrow();
  const [collapsed, setCollapsed] = useSetting('sidebarCollapsed');
  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
  }, []);
  const sidebar = useSidebarView(fail);
  // 左栏收起或在手机上时也订阅活动；离开学习页再回列表无需刷新。
  const activity = useActivity();
  // 左栏收起或抽屉关着时也一直听“在跑没有”，打开左栏时转圈是对的
  useRunning();
  /** 对话改过的名字叠上去（左栏“重命名”）。 */
  const sessions = useMemo(
    () =>
      withTitles(rawSessions, sidebar.view.titles).map((s) => ({
        ...s,
        lastVisibleAt: sessionActivityAt(s, activity),
      })),
    [rawSessions, sidebar.view.titles, activity],
  );

  const routeRef = useRef(route);
  routeRef.current = route;
  const go = useCallback((r: Route) => {
    // 换了项目、去全部项目或新建：旁边面板里的东西不再相干，先关上
    const pid = (x: Route | undefined) => (x !== undefined && 'projectId' in x ? x.projectId : '');
    if (pid(routeRef.current) !== pid(r)) setPanel((p) => ({ ...p, open: false }));
    setPageReveal(undefined);
    setRoute(r);
  }, []);

  // 地址 ↔ 现在在哪：页面换了写进地址（留一条历史）；后退、手改地址时照地址换页
  useEffect(() => {
    if (route === undefined) return;
    const now = parseRoute(window.location.hash);
    if (now === undefined || !sameRoute(now, route)) window.location.hash = formatRoute(route);
  }, [route]);
  useEffect(() => {
    const onHash = () => {
      const r = parseRoute(window.location.hash);
      if (r === undefined) return;
      const pid = (x: Route | undefined) =>
        x !== undefined && 'projectId' in x ? x.projectId : '';
      if (pid(routeRef.current) !== pid(r)) setPanel((p) => ({ ...p, open: false }));
      if (routeRef.current === undefined || !sameRoute(routeRef.current, r))
        setPageReveal(undefined);
      setRoute((cur) => (cur !== undefined && sameRoute(cur, r) ? cur : r));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const refresh = useCallback(async () => {
    const [{ projects }, { sessions }] = await Promise.all([api.projects(), api.listSessions()]);
    setProjects(projects);
    setSessions(sessions);
    setLoaded(true);
    // 地址里没写在哪：手机先到对话列表；宽屏有项目就进第一个项目的对话，一个都没有就去全部项目页（空状态）
    setRoute((r) => {
      if (r !== undefined) return r;
      if (isNarrow()) return { page: 'projects' };
      const first = projects[0]?.mainSessionId;
      return first !== undefined
        ? { page: 'chat', projectId: first, current: first }
        : { page: 'projects' };
    });
    return sessions;
  }, []);

  useEffect(() => {
    refresh().catch(fail);
    // 新开的对话、新谈定的方向、项目改名、讨论串的状态变了时刷新
    const resync = subscribeResync(() => {
      refresh().catch(fail);
    });
    const stop = api.events((e) => {
      if (e.type === 'record' && REFRESH_ON.has(e.record.type)) refresh().catch(fail);
    });
    return () => {
      stop();
      resync();
    };
  }, [refresh, fail]);

  const projectId = route !== undefined && 'projectId' in route ? route.projectId : undefined;
  const current = route?.page === 'chat' ? route.current : undefined;
  const page = route?.page;

  // 当前项目被从列表删掉（藏起来）了：换到第一个还在的项目；一个都没有就去全部项目页
  useEffect(() => {
    if (!sidebar.loaded || projectId === undefined) return;
    if (!sidebar.view.hidden.some((h) => h.kind === 'project' && h.id === projectId)) return;
    const next = buildSidebar({ projects, sessions: rawSessions, view: sidebar.view }).projects[0];
    go(
      next !== undefined
        ? { page: 'chat', projectId: next.id, current: next.id }
        : { page: 'projects' },
    );
  }, [sidebar.loaded, sidebar.view, projectId, projects, rawSessions, go]);

  // 地址里的项目或对话不存在（删了、换了数据目录、手输错了）：项目没了回全部项目页，对话没了回这个项目的项目对话
  useEffect(() => {
    if (!loaded || route === undefined || !('projectId' in route)) return;
    if (!projects.some((p) => p.mainSessionId === route.projectId)) {
      go({ page: 'projects' });
      return;
    }
    if (
      route.page === 'chat' &&
      route.current !== route.projectId &&
      !rawSessions.some((s) => s.sessionId === route.current && s.kind === 'loop')
    ) {
      go({ page: 'chat', projectId: route.projectId, current: route.projectId });
    }
  }, [loaded, route, projects, rawSessions, go]);

  const project = projects.find((p) => p.mainSessionId === projectId);
  const currentSession = sessions.find((s) => s.sessionId === current);
  // 旧的讨论串列表页（#/p/<项目>/threads）并进了左栏：进来就回项目对话
  useEffect(() => {
    if (route?.page === 'threads')
      go({ page: 'chat', projectId: route.projectId, current: route.projectId });
  }, [route, go]);
  const titleOf = useCallback(
    (id: string) => sessions.find((s) => s.sessionId === id)?.title,
    [sessions],
  );
  // 主对话里讨论串卡片的标题与状态：与右栏同一来源（W12 §4.1）
  const statusOf = useCallback((id: string) => threadStatus(sessions, id), [sessions]);
  const openMain = (id: string) => go({ page: 'chat', projectId: id, current: id });
  const showSession = useCallback(
    (id: string, list: SessionSummary[], target?: WorkspacePageTarget) => {
      const s = list.find((x) => x.sessionId === id);
      // 别的项目里的对话：连项目一起切过去
      const pid = s?.kind === 'main' ? id : (s?.parent ?? projectId);
      if (pid === undefined) return;
      go({ page: 'chat', projectId: pid, current: id });
      if (target !== undefined)
        setPageReveal({ ...target, sessionId: id, request: ++revealRequest.current });
    },
    [go, projectId],
  );
  const sessionsRef = useRef(rawSessions);
  sessionsRef.current = rawSessions;
  const open = useCallback(
    (id: string, target?: WorkspacePageTarget) => {
      // 列表里有就马上切过去（手机上每次先等列表回来很慢）；新开的对话可能还不在列表里：先刷新再切过去
      if (sessionsRef.current.some((s) => s.sessionId === id)) {
        showSession(id, sessionsRef.current, target);
        return;
      }
      refresh()
        .then((list) => showSession(id, list, target))
        .catch(fail);
    },
    [refresh, fail, showSession],
  );

  const panelApi = useMemo<PanelApi>(
    () => ({
      show: (t) =>
        setPanel((p) => {
          if (!p.open) return { open: true, stack: [t] };
          const top = p.stack.at(-1);
          if (JSON.stringify(top) === JSON.stringify(t)) return p;
          return { open: true, stack: [...p.stack.slice(-19), t] };
        }),
      replace: (t) =>
        setPanel((p) => ({
          open: true,
          stack: p.open && p.stack.length > 0 ? [...p.stack.slice(0, -1), t] : [t],
        })),
    }),
    [],
  );

  const top = panel.stack.at(-1);
  const projectHeader = (label: string) => (
    <TopBar
      crumbs={[
        { label: project?.title || '项目', onClick: () => projectId && openMain(projectId) },
        { label },
      ]}
      right={
        projectId !== undefined ? (
          <ProjectActions projectId={projectId} page={page} onGo={go} />
        ) : undefined
      }
    />
  );
  const sidebarVisible = !narrow && !collapsed;
  // 手机版标题栏的返回：对话、新建项目回列表；资料、项目说明回项目对话；外观回设置；三个标签页本身没有返回
  const back =
    !narrow || page === undefined || page === 'projects' || page === 'usage' || page === 'settings'
      ? undefined
      : (page === 'materials' || page === 'instructions') && projectId !== undefined
        ? () => openMain(projectId)
        : page === 'appearance'
          ? () => go({ page: 'settings' })
          : () => go({ page: 'projects' });
  const tab =
    narrow && (page === 'projects' || page === 'usage' || page === 'settings') ? page : undefined;
  // 用量页里项目的先后：最近活动的在前（与列表同一来源）
  const recentProjects = useMemo(() => {
    const order = buildSidebar({
      projects,
      sessions: rawSessions,
      view: sidebar.view,
      activity,
    }).projects;
    const rank = new Map(order.map((p, i) => [p.id, i]));
    return projects
      .filter((p) => rank.has(p.mainSessionId))
      .sort((a, b) => (rank.get(a.mainSessionId) ?? 0) - (rank.get(b.mainSessionId) ?? 0));
  }, [projects, rawSessions, sidebar.view, activity]);

  const sidebarEl = (
    <Sidebar
      projects={projects}
      sessions={rawSessions}
      view={sidebar.view}
      active={{ page: page ?? 'projects', projectId, current }}
      onAct={(req) => void sidebar.act(req)}
      onOpenProject={openMain}
      onOpenChat={open}
      onOpenProjects={() => go({ page: 'projects' })}
      onNewProject={() => go({ page: 'new' })}
      onOpenPage={(pid, p) => go({ page: p, projectId: pid })}
      onThreadDeleted={(id) => {
        if (current === id && projectId !== undefined) openMain(projectId);
        refresh().catch(fail);
      }}
      onError={fail}
      {...(!narrow ? { onCollapse: () => setCollapsed(true) } : {})}
    />
  );

  return (
    <LayoutContext.Provider
      value={{
        narrow,
        sidebarVisible,
        openNav: () => (narrow ? go({ page: 'projects' }) : setCollapsed(false)),
        back,
      }}
    >
      <OpenSessionContext.Provider value={open}>
        <PanelContext.Provider value={panelApi}>
          <ProjectContext.Provider value={projectId}>
            <div className="flex h-dvh">
              {!narrow && !collapsed && sidebarEl}
              <main className="bg-background relative flex min-h-0 min-w-0 flex-1 flex-col">
                {error !== undefined && (
                  <div
                    role="alert"
                    className="border-destructive/30 bg-destructive/8 text-destructive-foreground flex items-start justify-between gap-3 border-b px-4 py-2 text-sm"
                  >
                    <span className="min-w-0 break-words">{error}</span>
                    <button
                      type="button"
                      className="shrink-0 text-xs underline-offset-2 hover:underline"
                      onClick={() => setError(undefined)}
                    >
                      关闭
                    </button>
                  </div>
                )}
                {page === 'projects' && narrow && (
                  <MobileHome
                    projects={projects}
                    sessions={rawSessions}
                    view={sidebar.view}
                    onAct={(req) => void sidebar.act(req)}
                    onOpenChat={open}
                    onOpenProject={openMain}
                    onOpenPage={(pid, p) => go({ page: p, projectId: pid })}
                    onThreadDeleted={() => {
                      refresh().catch(fail);
                    }}
                    onError={fail}
                  />
                )}
                {page === 'usage' && <UsageTab projects={recentProjects} onOpenChat={open} />}
                {page === 'settings' && (
                  <SettingsTab onAppearance={() => go({ page: 'appearance' })} />
                )}
                {page === 'appearance' && (
                  <AppearancePage onSettings={() => go({ page: 'settings' })} />
                )}
                {page === 'projects' && !narrow && (
                  <ProjectsPage
                    projects={projects}
                    sessions={rawSessions}
                    view={sidebar.view}
                    loaded={loaded}
                    header={<TopBar crumbs={[{ label: W.sidebar.allProjects }]} />}
                    onAct={(req) => void sidebar.act(req)}
                    onOpenProject={openMain}
                    onOpenChat={open}
                    onNewProject={() => go({ page: 'new' })}
                  />
                )}
                {page === 'new' && (
                  <NewProject
                    header={
                      <TopBar
                        crumbs={[
                          {
                            label: W.sidebar.allProjects,
                            onClick: () => go({ page: 'projects' }),
                          },
                          { label: W.sidebar.newProjectLong },
                        ]}
                      />
                    }
                    onCreated={(id) => {
                      refresh()
                        .then(() => openMain(id))
                        .catch(fail);
                    }}
                    onError={fail}
                  />
                )}
                {projectId && page === 'materials' && (
                  <ProjectMaterialsPage
                    key={projectId}
                    projectId={projectId}
                    header={projectHeader('资料')}
                    onOpenOriginal={(material) => panelApi.show({ kind: 'original', material })}
                  />
                )}
                {projectId && page === 'instructions' && (
                  <ProjectInstructionsPage
                    key={projectId}
                    projectId={projectId}
                    header={projectHeader('项目说明')}
                  />
                )}
                {current !== undefined &&
                  projectId !== undefined &&
                  page === 'chat' &&
                  // 列表读回来、认得出是哪种对话再画（不把还没认出的当学习对话显示）
                  project !== undefined &&
                  (currentSession?.kind === 'loop' ? (
                    // 学习对话（旧的也在竖流里只读显示，W19）
                    <LearnPage
                      key={current}
                      sessionId={current}
                      {...(pageReveal?.sessionId === current ? { reveal: pageReveal } : {})}
                      title={currentSession.title}
                      projectTitle={project.title}
                      headerExtra={<ProjectActions projectId={projectId} page={page} onGo={go} />}
                      onError={fail}
                      onProject={() => openMain(projectId)}
                    />
                  ) : current === projectId ? (
                    <Conversation
                      key={current}
                      sessionId={current}
                      projectId={projectId}
                      projectTitle={project.title}
                      titleOf={titleOf}
                      statusOf={statusOf}
                      headerExtra={<ProjectActions projectId={projectId} page={page} onGo={go} />}
                      onError={fail}
                      onProject={() => openMain(projectId)}
                    />
                  ) : null)}
              </main>
              {tab !== undefined && (
                <TabBar
                  active={tab}
                  onGo={(t) => go({ page: t })}
                  {...(tab === 'projects' ? { onCompose: () => go({ page: 'new' }) } : {})}
                />
              )}
              {panel.open && top !== undefined && (
                <aside
                  className={cn(
                    'bg-background flex shrink-0 flex-col',
                    narrow
                      ? 'fixed inset-0 z-50'
                      : // 面板里都是看书的（资料、原文、原件页面），放宽一些
                        'w-[min(44rem,48vw)] border-s',
                  )}
                >
                  <EvidencePanel
                    target={top}
                    canBack={panel.stack.length > 1}
                    onBack={() => setPanel((p) => ({ ...p, stack: p.stack.slice(0, -1) }))}
                    onClose={() => setPanel((p) => ({ ...p, open: false }))}
                  />
                </aside>
              )}
            </div>
          </ProjectContext.Provider>
        </PanelContext.Provider>
      </OpenSessionContext.Provider>
    </LayoutContext.Provider>
  );
}
