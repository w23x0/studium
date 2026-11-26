import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeftIcon, FolderIcon, MessageCircleIcon, SearchIcon } from 'lucide-react';
import { Modal } from '@/components/input/modal';
import { Button } from '@/components/ui/button';
import { chatSub, chatTitle, searchSidebar, type SidebarData } from '../../sidebar-model.ts';
import { workspaceApi } from '../../api-workspace.ts';
import type {
  WorkspacePageTarget,
  WorkspaceSearchHit,
  WorkspaceSearchResponse,
  WorkspaceSearchSource,
} from '../../../shared/protocol-workspace.ts';
import { usePanel } from '../../panel.ts';
import { shortTime } from '../../evidence-model.ts';
import { ExcerptView } from '../sources/excerpt-view.tsx';

export function SearchDialog(props: {
  data: SidebarData;
  projectId?: string | undefined;
  onClose: () => void;
  onOpenProject: (id: string) => void;
  onOpenChat: (id: string, target?: WorkspacePageTarget) => void;
}) {
  const [q, setQ] = useState('');
  const [inProject, setInProject] = useState(false);
  const [source, setSource] = useState<WorkspaceSearchSource>('page');
  const [results, setResults] = useState<WorkspaceSearchResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [excerpt, setExcerpt] = useState<{ session: string; line: number }>();
  const panel = usePanel();
  const empty = !q.trim();
  const scope = inProject ? props.projectId : undefined;
  const openHit = (hit: WorkspaceSearchHit) => {
    if (hit.kind === 'page') props.onOpenChat(hit.sessionId, hit.target);
    else setExcerpt({ session: hit.sessionId, line: hit.line });
  };
  const hits = useMemo(() => {
    const data = scope
      ? {
          ...props.data,
          projects: props.data.projects.filter((p) => p.id === scope),
          chats: props.data.chats.filter((c) => c.projectId === scope),
        }
      : props.data;
    return empty
      ? { projects: [], chats: data.chats.slice(0, 5) }
      : searchSidebar(q, data, '项目对话');
  }, [q, empty, props.data, scope]);
  useEffect(() => {
    setResults(undefined);
    setError('');
    if (!q.trim()) {
      setBusy(false);
      return;
    }
    setBusy(true);
    const abort = new AbortController();
    const timer = setTimeout(() => {
      workspaceApi
        .search(q.trim(), scope, abort.signal, source)
        .then((data) => {
          if (abort.signal.aborted) return;
          setResults(data);
          setBusy(false);
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
          }
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [q, scope, source]);
  return (
    <Modal
      label="搜索"
      onClose={props.onClose}
      className="flex w-[min(46rem,94vw)] min-w-0 flex-col overflow-hidden p-0"
    >
      {excerpt ? (
        <>
          <div className="border-b p-3">
            <Button variant="ghost" size="sm" onClick={() => setExcerpt(undefined)}>
              <ArrowLeftIcon />
              返回搜索
            </Button>
          </div>
          <div className="max-h-[75dvh] overflow-y-auto p-4">
            <ExcerptView session={excerpt.session} line={excerpt.line} onOpen={props.onOpenChat} />
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 border-b px-4 py-3 pe-10">
            <SearchIcon className="text-muted-foreground size-4 shrink-0" />
            <input
              autoFocus
              data-testid="search-input"
              aria-label="搜索项目、讨论串和学习内容"
              placeholder={
                source === 'page'
                  ? '找项目、讨论串，或学习页里的内容…'
                  : '找项目、讨论串，或说过的话…'
              }
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                const project = hits.projects[0];
                const chat = hits.chats[0];
                const message = results?.hits[0];
                if (project) props.onOpenProject(project.id);
                else if (chat) props.onOpenChat(chat.id);
                else if (message) openHit(message);
              }}
            />
          </div>
          <div className="flex gap-1 border-b px-4 py-2" role="group" aria-label="搜索内容范围">
            <Button
              size="sm"
              variant={source === 'page' ? 'secondary' : 'ghost'}
              aria-pressed={source === 'page'}
              onClick={() => setSource('page')}
            >
              当前学习页
            </Button>
            <Button
              size="sm"
              variant={source === 'messages' ? 'secondary' : 'ghost'}
              aria-pressed={source === 'messages'}
              onClick={() => setSource('messages')}
            >
              发话原文
            </Button>
          </div>
          <div className="text-muted-foreground flex flex-wrap items-center gap-4 border-b px-4 py-2 text-xs">
            {props.projectId && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={inProject}
                  onChange={(e) => setInProject(e.target.checked)}
                />
                只搜当前项目
              </label>
            )}
            <span>{source === 'page' ? '当前页面文字，不含动态图表' : '当时的发话与上下文'}</span>
            {!empty && (
              <button
                type="button"
                className="ms-auto underline underline-offset-4"
                onClick={() => {
                  panel.show({ kind: 'search', q: q.trim(), ...(inProject ? {} : { all: true }) });
                  props.onClose();
                }}
              >
                改搜资料正文
              </button>
            )}
          </div>
          <div className="max-h-[65dvh] overflow-y-auto p-2 text-sm">
            {hits.projects.length > 0 && (
              <Section title="项目">
                {hits.projects.map((p) => (
                  <Hit
                    key={p.id}
                    icon={<FolderIcon />}
                    title={p.title}
                    onClick={() => props.onOpenProject(p.id)}
                  />
                ))}
              </Section>
            )}
            {hits.chats.length > 0 && (
              <Section title={empty ? '最近对话' : '讨论串与项目对话'}>
                {hits.chats.map((c) => (
                  <Hit
                    key={c.id}
                    icon={<MessageCircleIcon />}
                    title={chatTitle(c)}
                    sub={chatSub(c)}
                    onClick={() => props.onOpenChat(c.id)}
                  />
                ))}
              </Section>
            )}
            {busy && (
              <p role="status" className="text-muted-foreground px-3 py-4">
                {source === 'page' ? '正在查找当前学习页…' : '正在查找发话原文…'}
              </p>
            )}
            {error && (
              <p role="alert" className="text-destructive-foreground px-3 py-3">
                {error}
              </p>
            )}
            {results && (
              <Section
                title={`${source === 'page' ? '当前学习页' : '发话原文'} · ${String(results.total)} 处`}
              >
                {results.hits.map((h) => (
                  <button
                    key={`${h.sessionId}:${h.kind === 'page' ? h.target.path : String(h.line)}`}
                    className="hover:bg-accent flex flex-col gap-1.5 rounded-md px-2.5 py-2.5 text-left"
                    onClick={() => openHit(h)}
                  >
                    <span className="text-muted-foreground text-xs">
                      {h.projectTitle} / {h.sessionTitle} · {shortTime(h.at)}
                    </span>
                    <span className="line-clamp-3 whitespace-pre-wrap break-words leading-relaxed">
                      {h.snippet}
                    </span>
                    <span className="text-primary text-xs">
                      {h.kind === 'page' ? '打开学习页并定位' : '查看原文上下文'}
                    </span>
                  </button>
                ))}
                {results.total > results.hits.length && (
                  <p className="text-muted-foreground px-3 py-2 text-xs">
                    只显示前 {results.hits.length} 处，可以增加关键词或限定项目。
                  </p>
                )}
              </Section>
            )}
            {!busy &&
              !error &&
              hits.projects.length === 0 &&
              hits.chats.length === 0 &&
              (!results || results.total === 0) && (
                <p className="text-muted-foreground px-3 py-8 text-center">
                  {empty ? '还没有对话' : '没有找到相关内容'}
                </p>
              )}
          </div>
        </>
      )}
    </Modal>
  );
}
function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 pb-3">
      <h2 className="text-muted-foreground px-2.5 pt-2 pb-1 text-xs font-medium">{props.title}</h2>
      {props.children}
    </section>
  );
}
function Hit(props: { icon: ReactNode; title: string; sub?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="hover:bg-accent flex h-9 items-center gap-2 rounded-md px-2.5 text-left [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
      onClick={props.onClick}
    >
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.title}</span>
      {props.sub && (
        <span className="text-muted-foreground max-w-32 truncate text-xs">{props.sub}</span>
      )}
    </button>
  );
}
