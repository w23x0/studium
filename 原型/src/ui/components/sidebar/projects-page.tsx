// 全部项目页 + 随手快问直开入口（深入 4：零摩擦发起不归项目的随手快问串，事后可一键归入任意项目）。
import { useMemo, useState, type ReactNode } from 'react';
import {
  ArrowUpIcon,
  FolderIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  PlusIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProjectSummary, SessionSummary } from '../../../shared/protocol.ts';
import type { SidebarActionRequest, SidebarView } from '../../../shared/sidebar.ts';
import { api } from '../../api.ts';
import { shortTime } from '../../evidence-model.ts';
import { useActivity } from '../../hooks/use-sidebar.ts';
import { buildSidebar, isPinned } from '../../sidebar-model.ts';
import { W } from '../../wording.ts';
import { RowMenu, type RowActions } from './sidebar-row.tsx';

const S = W.sidebar;

function rowActions(
  p: { id: string; title: string },
  view: SidebarView,
  onAct: (req: SidebarActionRequest) => void,
): RowActions {
  return {
    pinned: isPinned(view, { kind: 'project', id: p.id }),
    currentTitle: p.title,
    removeHint: S.removeProjectHint,
    onAct: (action, title) =>
      onAct({ kind: 'project', id: p.id, action, ...(title !== undefined ? { title } : {}) }),
  };
}

export function ProjectsPage(props: {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  view: SidebarView;
  header: ReactNode;
  loaded: boolean;
  onAct: (req: SidebarActionRequest) => void;
  onOpenProject: (id: string) => void;
  onNewProject: () => void;
  onOpenChat: (id: string) => void;
  onError?: (e: unknown) => void;
}) {
  const activity = useActivity();
  const [quickText, setQuickText] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);

  const data = useMemo(() => {
    const d = buildSidebar({
      projects: props.projects,
      sessions: props.sessions,
      view: props.view,
      activity,
    });
    const pinned = (id: string) => isPinned(props.view, { kind: 'project', id });
    return {
      ...d,
      projects: [
        ...d.projects.filter((p) => pinned(p.id)),
        ...d.projects.filter((p) => !pinned(p.id)),
      ],
    };
  }, [props.projects, props.sessions, props.view, activity]);

  const submitQuickAsk = async () => {
    const t = quickText.trim();
    if (t === '' || quickBusy) return;
    setQuickBusy(true);
    try {
      const res = await api.createThread({ text: t });
      setQuickText('');
      props.onOpenChat(res.session.sessionId);
    } catch (e) {
      props.onError?.(e);
    } finally {
      setQuickBusy(false);
    }
  };

  return (
    <div data-testid="projects-page" className="flex h-full flex-col">
      {props.header}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-(--gutter) pt-6 pb-16 sm:pt-10">
          {/* 随手快问直开区 */}
          <form
            className="composer-surface flex flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void submitQuickAsk();
            }}
          >
            <textarea
              data-testid="quick-ask-input"
              rows={2}
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              placeholder="随手快问：不必先建项目，直接问一个概念、推一步公式（事后可随时归入项目）…"
              className="placeholder:text-muted-foreground/70 max-h-44 min-h-16 w-full resize-none bg-transparent px-3.5 pt-3 text-[0.9375rem] leading-6 outline-none"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submitQuickAsk();
                }
              }}
            />
            <div className="flex items-center justify-between gap-2 px-3.5 pt-1 pb-2.5">
              <span className="text-muted-foreground text-xs">
                全局常驻认知账本与个人说明自动生效
              </span>
              <Button
                type="submit"
                size="sm"
                data-testid="quick-ask-submit"
                className="rounded-full px-3.5"
                disabled={quickBusy || quickText.trim() === ''}
              >
                {quickBusy ? (
                  <LoaderCircleIcon className="size-4 animate-spin" />
                ) : (
                  <ArrowUpIcon className="size-4" />
                )}
                随手快问
              </Button>
            </div>
          </form>

          {/* 全部项目区 */}
          <div className="flex flex-col gap-3">
            <div className="flex items-end gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <h2 className="text-xl font-semibold tracking-tight">{S.allProjects}</h2>
                <p className="text-muted-foreground text-sm">
                  长期推进的学科或工程课题（带专属资料库与外部工程目录）。
                </p>
              </div>
              <Button className="ms-auto" size="sm" onClick={props.onNewProject}>
                <PlusIcon />
                {S.newProjectLong}
              </Button>
            </div>

            {data.projects.length === 0 ? (
              props.loaded && (
                <div
                  data-testid="projects-empty"
                  className="text-muted-foreground rounded-xl border border-dashed px-4 py-10 text-center text-sm"
                >
                  {S.noProjects}
                </div>
              )
            ) : (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {data.projects.map((p) => {
                  const threads = data.chats.filter(
                    (s) => s.chatKind === 'loop' && s.projectId === p.id,
                  );
                  const recent = threads[0];
                  return (
                    <li key={p.id}>
                      <RowMenu actions={rowActions(p, props.view, props.onAct)} label={p.title}>
                        {({ openMenu, menuOpen, trigger }) => (
                          <div
                            data-testid="project-card"
                            className={cn(
                              'bg-card group/row relative flex h-full flex-wrap items-start gap-2 rounded-xl border p-2 shadow-xs/5 transition-colors',
                              menuOpen ? 'border-foreground/20' : 'hover:border-foreground/20',
                            )}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              openMenu();
                            }}
                          >
                            <button
                              type="button"
                              className="flex min-w-0 flex-1 flex-col gap-1 px-2.5 py-2 text-left"
                              onClick={() => props.onOpenProject(p.id)}
                            >
                              <span className="flex items-center gap-2 font-medium">
                                <FolderIcon className="text-muted-foreground size-4 shrink-0" />
                                <span className="truncate">{p.title}</span>
                                {isPinned(props.view, { kind: 'project', id: p.id }) && (
                                  <span className="text-muted-foreground text-xs font-normal">
                                    {S.pinned}
                                  </span>
                                )}
                              </span>
                              {p.lastAt !== '' && (
                                <span className="text-muted-foreground text-xs">
                                  {S.lastActive} {shortTime(p.lastAt)}
                                </span>
                              )}
                            </button>
                            <div className="pt-1.5 pe-1">{trigger}</div>
                            <div className="text-muted-foreground w-full border-t px-2.5 pt-2.5 pb-0.5 text-xs">
                              {threads.length} 个讨论串
                            </div>
                            {recent && (
                              <button
                                className="hover:bg-accent flex w-full flex-col gap-1 rounded-lg px-2.5 py-2.5 text-left"
                                onClick={() => props.onOpenChat(recent.id)}
                              >
                                <span className="text-info-foreground text-xs font-medium">
                                  继续最近讨论 →
                                </span>
                                <span className="line-clamp-2 text-sm font-medium">
                                  {recent.title}
                                </span>
                                <span className="text-muted-foreground text-xs">
                                  {shortTime(recent.lastAt)}
                                </span>
                              </button>
                            )}
                          </div>
                        )}
                      </RowMenu>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* 未归属项目的随手快问串列表 */}
          {data.quickChats.length > 0 && (
            <section className="flex flex-col gap-2.5">
              <h3 className="text-muted-foreground text-xs font-medium">
                随手快问（未归入项目 · {String(data.quickChats.length)}）
              </h3>
              <ul className="bg-card divide-y rounded-xl border">
                {data.quickChats.slice(0, 10).map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => props.onOpenChat(c.id)}
                      className="hover:bg-accent/50 flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm"
                    >
                      <MessageCircleIcon className="text-muted-foreground size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-medium">{c.title}</span>
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {shortTime(c.lastAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
