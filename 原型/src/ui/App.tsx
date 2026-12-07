// 应用主外壳（深入 1–4 统一架构）：
// 左栏（项目文件夹 + 随手快问） · 中央主视图（全部项目与快问 / 新建项目 / 确定性项目主页 / 单栏学习讨论串 / 资料 / 长期说明） · 右侧出处面板。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { ProjectSummary, SessionSummary } from '../shared/protocol.ts';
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
import { ProjectHome } from './components/project/project-home.tsx';

const REFRESH_ON = new Set<string>([
  'session_opened',
  'project_title',
  'thread_assigned',
  'route_note',
  'thread_closed',
  'thread_reopened',
  'thread_title',
  'thread_deleted',
]);

interface PanelState {
  open: boolean;
  stack: PanelTarget[];
}

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [rawSessions, setSessions] = useState<SessionSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState<Route | undefined>(() => parseRoute(window.location.hash));
  const [panel, setPanel] = useState<PanelState>({ open: false, stack: [] });
  const [error, setError] = useState<string | undefined>();
  const narrow = useNarrow();
  const [collapsed, setCollapsed] = useSetting('sidebarCollapsed');
  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
  }, []);
  const sidebar = useSidebarView(fail);
  const activity = useActivity();
  useRunning();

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
    const pid = (x: Route | undefined) =>
      x !== undefined && 'projectId' in x ? (x.projectId ?? '') : '';
    if (pid(routeRef.current) !== pid(r)) setPanel((p) => ({ ...p, open: false }));
    setRoute(r);
  }, []);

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
        x !== undefined && 'projectId' in x ? (x.projectId ?? '') : '';
      if (pid(routeRef.current) !== pid(r)) setPanel((p) => ({ ...p, open: false }));
      setRoute((cur) => (cur !== undefined && sameRoute(cur, r) ? cur : r));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const refresh = useCallback(async () => {
    const [{ projects: pList }, { sessions: sList }] = await Promise.all([
      api.projects(),
      api.listSessions(),
    ]);
    setProjects(pList);
    setSessions(sList);
    setLoaded(true);
    setRoute((r) => {
      if (r !== undefined) return r;
      if (isNarrow()) return { page: 'projects' };
      const first = pList[0]?.mainSessionId;
      return first !== undefined ? { page: 'home', projectId: first } : { page: 'projects' };
    });
    return sList;
  }, []);

  useEffect(() => {
    refresh().catch(fail);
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

  const projectId =
    route !== undefined && 'projectId' in route && route.projectId !== ''
      ? route.projectId
      : undefined;
  const current = route?.page === 'chat' ? route.current : undefined;
  const page = route?.page;

  // 当前项目被隐藏：切到下一个可见项目或回全部项目页
  useEffect(() => {
    if (!sidebar.loaded || projectId === undefined) return;
    if (!sidebar.view.hidden.some((h) => h.kind === 'project' && h.id === projectId)) return;
    const next = buildSidebar({ projects, sessions: rawSessions, view: sidebar.view }).projects[0];
    go(next !== undefined ? { page: 'home', projectId: next.id } : { page: 'projects' });
  }, [sidebar.loaded, sidebar.view, projectId, projects, rawSessions, go]);

  // 项目或会话已不存在时的回退守卫
  useEffect(() => {
    if (!loaded || route === undefined) return;
    if (projectId !== undefined && !projects.some((p) => p.mainSessionId === projectId)) {
      go({ page: 'projects' });
      return;
    }
    if (route.page === 'chat') {
      const target = rawSessions.find((s) => s.sessionId === route.current && s.kind === 'loop');
      if (target === undefined) {
        go(projectId !== undefined ? { page: 'home', projectId } : { page: 'projects' });
      }
    }
  }, [loaded, route, projectId, projects, rawSessions, go]);

  const project = projects.find((p) => p.mainSessionId === projectId);
  const currentSession = sessions.find((s) => s.sessionId === current);

  const titleOf = useCallback(
    (id: string) => sessions.find((s) => s.sessionId === id)?.title,
    [sessions],
  );
  const statusOf = useCallback((id: string) => threadStatus(sessions, id), [sessions]);

  const openProjectHome = useCallback((id: string) => go({ page: 'home', projectId: id }), [go]);

  const showSession = useCallback(
    (id: string, list: SessionSummary[]) => {
      const s = list.find((x) => x.sessionId === id);
      if (s?.kind === 'main') {
        go({ page: 'home', projectId: id });
        return;
      }
      const pid = s?.projectId ?? s?.parent;
      go(
        pid !== undefined
          ? { page: 'chat', projectId: pid, current: id }
          : { page: 'chat', current: id },
      );
    },
    [go],
  );

  const sessionsRef = useRef(rawSessions);
  sessionsRef.current = rawSessions;
  const open = useCallback(
    (id: string) => {
      if (sessionsRef.current.some((s) => s.sessionId === id)) {
        showSession(id, sessionsRef.current);
        return;
      }
      refresh()
        .then((list) => showSession(id, list))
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
  const projectHeader = (label?: string) => (
    <TopBar
      crumbs={
        label !== undefined
          ? [
              {
                label: project?.title || '项目',
                onClick: () => projectId && openProjectHome(projectId),
              },
              { label },
            ]
          : [{ label: project?.title || '项目' }]
      }
      right={
        projectId !== undefined ? (
          <ProjectActions projectId={projectId} page={page} onGo={go} />
        ) : undefined
      }
    />
  );

  const sidebarVisible = !narrow && !collapsed;
  const back =
    !narrow || page === undefined || page === 'projects' || page === 'usage' || page === 'settings'
      ? undefined
      : (page === 'materials' || page === 'instructions' || page === 'legacy') &&
          projectId !== undefined
        ? () => openProjectHome(projectId)
        : page === 'chat' && projectId !== undefined
          ? () => openProjectHome(projectId)
          : page === 'appearance'
            ? () => go({ page: 'settings' })
            : () => go({ page: 'projects' });

  const tab =
    narrow && (page === 'projects' || page === 'usage' || page === 'settings') ? page : undefined;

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
      onOpenProject={openProjectHome}
      onOpenChat={open}
      onOpenProjects={() => go({ page: 'projects' })}
      onNewProject={() => go({ page: 'new' })}
      onOpenPage={(pid, p) => go({ page: p, projectId: pid })}
      onThreadDeleted={(id) => {
        if (current === id) {
          if (projectId !== undefined) openProjectHome(projectId);
          else go({ page: 'projects' });
        }
        refresh().catch(fail);
      }}
      onError={fail}
      {...(!narrow ? { onCollapse: () => setCollapsed(true) } : {})}
    />
  );

  const effectiveProjectId = projectId ?? currentSession?.projectId ?? currentSession?.parent;
  const effectiveProject = projects.find((p) => p.mainSessionId === effectiveProjectId);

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
          <ProjectContext.Provider value={effectiveProjectId}>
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
                    onOpenProject={openProjectHome}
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
                    onOpenProject={openProjectHome}
                    onOpenChat={open}
                    onNewProject={() => go({ page: 'new' })}
                    onError={fail}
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
                    onCreated={(id, firstThreadId) => {
                      refresh()
                        .then(() => {
                          if (firstThreadId !== undefined) {
                            go({ page: 'chat', projectId: id, current: firstThreadId });
                          } else {
                            openProjectHome(id);
                          }
                        })
                        .catch(fail);
                    }}
                    onError={fail}
                  />
                )}
                {projectId !== undefined && project !== undefined && page === 'home' && (
                  <ProjectHome
                    key={projectId}
                    projectId={projectId}
                    projectTitle={project.title}
                    sessions={sessions}
                    sidebarView={sidebar.view}
                    header={projectHeader()}
                    onOpenChat={open}
                    onOpenMaterials={() => go({ page: 'materials', projectId })}
                    onOpenInstructions={() => go({ page: 'instructions', projectId })}
                    onOpenLegacy={() => go({ page: 'legacy', projectId })}
                    onCreatedThread={(tid) => {
                      refresh()
                        .then(() => go({ page: 'chat', projectId, current: tid }))
                        .catch(fail);
                    }}
                    onError={fail}
                  />
                )}
                {projectId !== undefined && project !== undefined && page === 'legacy' && (
                  <Conversation
                    key={`legacy:${projectId}`}
                    sessionId={projectId}
                    projectId={projectId}
                    projectTitle={project.title}
                    titleOf={titleOf}
                    statusOf={statusOf}
                    headerExtra={<ProjectActions projectId={projectId} page={page} onGo={go} />}
                    onError={fail}
                    onProject={() => openProjectHome(projectId)}
                  />
                )}
                {projectId !== undefined && page === 'materials' && (
                  <ProjectMaterialsPage
                    key={projectId}
                    projectId={projectId}
                    header={projectHeader('资料')}
                    onOpenOriginal={(material) => panelApi.show({ kind: 'original', material })}
                  />
                )}
                {projectId !== undefined && page === 'instructions' && (
                  <ProjectInstructionsPage
                    key={projectId}
                    projectId={projectId}
                    header={projectHeader('长期说明')}
                  />
                )}
                {current !== undefined && page === 'chat' && currentSession?.kind === 'loop' && (
                  <LearnPage
                    key={current}
                    sessionId={current}
                    title={currentSession.title}
                    {...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {})}
                    {...(effectiveProject !== undefined
                      ? { projectTitle: effectiveProject.title }
                      : {})}
                    projects={projects}
                    headerExtra={
                      effectiveProjectId !== undefined ? (
                        <ProjectActions projectId={effectiveProjectId} page={page} onGo={go} />
                      ) : undefined
                    }
                    onError={fail}
                    onBackHome={() => {
                      if (effectiveProjectId !== undefined) openProjectHome(effectiveProjectId);
                      else go({ page: 'projects' });
                    }}
                    onAssigned={(newPid) => {
                      refresh()
                        .then(() => go({ page: 'chat', projectId: newPid, current }))
                        .catch(fail);
                    }}
                  />
                )}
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
                    narrow ? 'fixed inset-0 z-50' : 'w-[min(44rem,48vw)] border-s',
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
