// 纯确定性项目主页（Project Home，深入 4）：
// - 无 AI 协调者中转，学习者在中央输入框直接开启通用单栏讨论串，或拖入资料文件归入本项目；
// - 聚合展示项目/全局长期说明、静态资料入口、显式绑定的本机外部只读工程目录及 engineering-log.jsonl 动态（一键“就此开串”）；
// - 列出本项目的置顶与近期讨论串（附路线路标与派生来源）。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArchiveIcon,
  ArrowUpIcon,
  CornerUpRightIcon,
  FilesIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LoaderCircleIcon,
  LoaderIcon,
  MessageSquarePlusIcon,
  MilestoneIcon,
  PaperclipIcon,
  PinIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/input/modal';
import { UploadResult } from '@/components/input/upload-result';
import { collectDroppedFiles, pickedFiles, type PickedFile } from '@/files';
import { cn } from '@/lib/utils';
import type {
  EngineeringDirView,
  EngineeringLogEntryView,
  ProjectHomeResponse,
  SessionSummary,
} from '../../../shared/protocol.ts';
import type { SidebarView } from '../../../shared/sidebar.ts';
import { api, subscribeResync } from '../../api.ts';
import { projectApi } from '../../api-project.ts';
import { useRunning } from '../../hooks/use-running.ts';
import { relativeTime } from '../../relative-time.ts';
import { isPinned } from '../../sidebar-model.ts';

export interface ProjectHomeProps {
  projectId: string;
  projectTitle: string;
  sessions: SessionSummary[];
  sidebarView: SidebarView;
  header: ReactNode;
  onOpenChat: (sessionId: string) => void;
  onOpenMaterials: () => void;
  onOpenInstructions: () => void;
  onOpenLegacy: () => void;
  onCreatedThread: (sessionId: string) => void;
  onError: (e: unknown) => void;
}

export function ProjectHome(props: ProjectHomeProps) {
  const { projectId, onError } = props;
  const [home, setHome] = useState<ProjectHomeResponse | undefined>(undefined);
  const [text, setText] = useState('');
  const [starting, setStarting] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<ReactNode>(undefined);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const [bindModal, setBindModal] = useState(false);
  const [bindPath, setBindPath] = useState('');
  const [bindName, setBindName] = useState('');
  const [bindBusy, setBindBusy] = useState(false);

  const [engThreadTarget, setEngThreadTarget] = useState<EngineeringLogEntryView | undefined>(
    undefined,
  );
  const [engPrompt, setEngPrompt] = useState('');
  const [engBusy, setEngBusy] = useState(false);

  const running = useRunning();

  const loadHome = useCallback(async () => {
    try {
      setHome(await projectApi.home(projectId));
    } catch (e) {
      onError(e);
    }
  }, [projectId, onError]);

  useEffect(() => {
    void loadHome();
    const stopResync = subscribeResync(() => {
      void loadHome();
    });
    const stopEvents = api.events((ev) => {
      if (ev.type === 'global_instructions') void loadHome();
      if (ev.type === 'record' && ev.sessionId === projectId) void loadHome();
    });
    return () => {
      stopResync();
      stopEvents();
    };
  }, [projectId, loadHome]);

  const projectThreads = useMemo(() => {
    const hidden = new Set(
      props.sidebarView.hidden.filter((h) => h.kind === 'session').map((h) => h.id),
    );
    const all = props.sessions
      .filter(
        (s) =>
          s.kind === 'loop' && (s.projectId ?? s.parent) === projectId && !hidden.has(s.sessionId),
      )
      .sort((a, b) =>
        (b.lastVisibleAt ?? b.lastAt ?? b.openedAt).localeCompare(
          a.lastVisibleAt ?? a.lastAt ?? a.openedAt,
        ),
      );
    const pinned = all.filter((s) =>
      isPinned(props.sidebarView, { kind: 'session', id: s.sessionId }),
    );
    const recents = all.filter(
      (s) => !isPinned(props.sidebarView, { kind: 'session', id: s.sessionId }),
    );
    return { pinned, recents, total: all.length };
  }, [props.sessions, props.sidebarView, projectId]);

  const startNewThread = async () => {
    const trimmed = text.trim();
    if (trimmed === '' || starting) return;
    setStarting(true);
    try {
      const res = await api.createThread({ projectId, text: trimmed });
      setText('');
      props.onCreatedThread(res.session.sessionId);
    } catch (e) {
      onError(e);
    } finally {
      setStarting(false);
    }
  };

  const handleUploadFiles = async (files: PickedFile[]) => {
    if (files.length === 0 || uploading) return;
    setUploading(true);
    setUploadNotice(
      <span className="text-muted-foreground">正在上传 {String(files.length)} 个文件…</span>,
    );
    try {
      const r = await api.upload(projectId, files);
      setUploadNotice(<UploadResult projectId={projectId} items={r.items} />);
      void loadHome();
    } catch (e) {
      setUploadNotice(
        <span className="text-destructive-foreground">
          {e instanceof Error ? e.message : String(e)}
        </span>,
      );
    } finally {
      setUploading(false);
    }
  };

  const submitBindDir = async () => {
    if (bindPath.trim() === '' || bindBusy) return;
    setBindBusy(true);
    try {
      const { dirs } = await projectApi.addEngineeringDir(projectId, {
        path: bindPath.trim(),
        ...(bindName.trim() !== '' ? { name: bindName.trim() } : {}),
      });
      setHome((prev) => (prev !== undefined ? { ...prev, engineeringDirs: dirs } : prev));
      setBindModal(false);
      setBindPath('');
      setBindName('');
    } catch (e) {
      onError(e);
    } finally {
      setBindBusy(false);
    }
  };

  const startFromEngEntry = async () => {
    if (engThreadTarget === undefined || engBusy) return;
    setEngBusy(true);
    try {
      const promptText =
        engPrompt.trim() ||
        `围绕工程日志 ${engThreadTarget.dirName}/engineering-log.jsonl L${String(engThreadTarget.line)}（${engThreadTarget.summary}）展开分析。`;
      const res = await api.createThread({
        projectId,
        text: promptText,
        engLogOrigin: {
          dirId: engThreadTarget.dirId,
          dirName: engThreadTarget.dirName,
          line: engThreadTarget.line,
        },
      });
      setEngThreadTarget(undefined);
      setEngPrompt('');
      props.onCreatedThread(res.session.sessionId);
    } catch (e) {
      onError(e);
    } finally {
      setEngBusy(false);
    }
  };

  const dirs: EngineeringDirView[] = home?.engineeringDirs ?? [];

  return (
    <div
      data-testid="project-home"
      className="flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(false);
        void collectDroppedFiles(e.dataTransfer).then(handleUploadFiles);
      }}
    >
      {props.header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-(--gutter) pt-6 pb-16 sm:pt-10">
          {/* 1. 项目头与新讨论串直开输入区 */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
                {props.projectTitle}
              </h1>
              <p className="text-muted-foreground text-sm">
                直接开启一条新的学习或排障讨论串；拖入 PDF、讲义或代码将归入本项目静态资料库。
              </p>
            </div>

            <form
              className={cn(
                'composer-surface flex flex-col transition-shadow',
                dragging && 'ring-primary ring-2 ring-dashed',
              )}
              onSubmit={(e) => {
                e.preventDefault();
                void startNewThread();
              }}
            >
              {uploadNotice !== undefined && (
                <div className="border-b px-3.5 py-2 text-xs">{uploadNotice}</div>
              )}
              <textarea
                data-testid="project-home-composer"
                rows={3}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="写下今天要推算的问题、卡住的公式，或贴入你的尝试…"
                className="placeholder:text-muted-foreground/70 max-h-56 min-h-20 w-full resize-none bg-transparent px-3.5 pt-3 text-[0.9375rem] leading-6 outline-none"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void startNewThread();
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2">
                <div className="flex items-center gap-1">
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const files = pickedFiles(e.currentTarget.files ?? []);
                      e.currentTarget.value = '';
                      if (files.length > 0) void handleUploadFiles(files);
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={uploading}
                    onClick={() => fileInput.current?.click()}
                  >
                    <PaperclipIcon className="size-3.5" />
                    上传资料
                  </Button>
                </div>
                <Button
                  type="submit"
                  size="sm"
                  data-testid="project-home-start-btn"
                  className="rounded-full px-3.5"
                  disabled={starting || text.trim() === ''}
                >
                  {starting ? (
                    <LoaderCircleIcon className="size-4 animate-spin" />
                  ) : (
                    <ArrowUpIcon className="size-4" />
                  )}
                  新开讨论串
                </Button>
              </div>
            </form>
          </section>

          {/* 2. 容器底座卡片（长期说明 / 静态资料 / 外部工程挂载） */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="项目底座">
            <button
              type="button"
              data-testid="home-card-instructions"
              onClick={props.onOpenInstructions}
              className="bg-card hover:border-foreground/20 flex flex-col gap-1.5 rounded-xl border p-3.5 text-left transition-colors"
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <SlidersHorizontalIcon className="text-muted-foreground size-4 shrink-0" />
                长期说明
              </span>
              <span className="text-muted-foreground line-clamp-2 text-xs leading-relaxed">
                {home?.instructions.text
                  ? home.instructions.text
                  : '尚未设置项目说明（点击编辑项目或全局说明）'}
              </span>
              {home !== undefined && home.globalInstructions.rev > 0 && (
                <span className="text-muted-foreground/80 mt-auto pt-1 text-[0.7rem]">
                  全局个人说明 v{String(home.globalInstructions.rev)} 生效中
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="home-card-materials"
              onClick={props.onOpenMaterials}
              className="bg-card hover:border-foreground/20 flex flex-col gap-1.5 rounded-xl border p-3.5 text-left transition-colors"
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <FilesIcon className="text-muted-foreground size-4 shrink-0" />
                静态资料
              </span>
              <span className="text-muted-foreground text-xs leading-relaxed">
                {home === undefined
                  ? '读取中…'
                  : home.materialCount > 0
                    ? `共 ${String(home.materialCount)} 份可读资料与学习记录`
                    : '暂无资料（点击添加或直接拖入文件）'}
              </span>
            </button>

            <div
              data-testid="home-card-engineering"
              className="bg-card flex flex-col gap-1.5 rounded-xl border p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <FolderGit2Icon className="text-muted-foreground size-4 shrink-0" />
                  外部工程目录
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => setBindModal(true)}
                >
                  <PlusIcon className="size-3" />
                  绑定
                </Button>
              </div>
              <span className="text-muted-foreground text-xs leading-relaxed">
                {dirs.length > 0
                  ? `已只读挂载 ${String(dirs.length)} 个本机工程目录`
                  : '显式绑定 KiCad / CAD / 代码工程目录，实时读取 engineering-log.jsonl'}
              </span>
            </div>
          </section>

          {/* 3. 外部工程目录与 engineering-log.jsonl 动态 */}
          {dirs.length > 0 && (
            <section className="flex flex-col gap-3" aria-label="外部工程动态">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium">外部工程目录与状态日志（只读）</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => void loadHome()}
                >
                  刷新日志
                </Button>
              </div>
              <div className="flex flex-col gap-3">
                {dirs.map((d) => (
                  <div key={d.id} className="bg-card rounded-xl border p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <FolderGit2Icon className="text-muted-foreground size-4 shrink-0" />
                        <span className="font-medium text-sm">{d.name}</span>
                        <code className="text-muted-foreground truncate text-xs">{d.path}</code>
                        {!d.exists && (
                          <span className="text-destructive-foreground text-xs">
                            （目录不存在）
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-muted-foreground">日志 {String(d.logLines)} 行</span>
                        <button
                          type="button"
                          title="解除绑定（不删本机文件）"
                          className="text-muted-foreground hover:text-destructive-foreground p-1"
                          onClick={() => {
                            projectApi
                              .removeEngineeringDir(projectId, d.id)
                              .then(({ dirs: next }) =>
                                setHome((prev) =>
                                  prev !== undefined ? { ...prev, engineeringDirs: next } : prev,
                                ),
                              )
                              .catch(onError);
                          }}
                        >
                          <Trash2Icon className="size-3.5" />
                        </button>
                      </div>
                    </div>
                    {d.recentEntries.length > 0 && (
                      <ul className="mt-3 flex flex-col divide-y border-t pt-1">
                        {d.recentEntries.slice(0, 6).map((entry) => (
                          <li
                            key={`${entry.dirId}:${String(entry.line)}`}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                          >
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                              <span className="text-muted-foreground font-mono">
                                L{String(entry.line)}
                              </span>
                              <span className="bg-muted rounded px-1.5 py-0.5 font-medium">
                                {entry.kind}
                              </span>
                              {entry.origin !== undefined && (
                                <span
                                  className={cn(
                                    'rounded px-1.5 py-0.5',
                                    entry.origin === 'human_proposed'
                                      ? 'bg-primary/10 text-primary'
                                      : 'bg-muted text-muted-foreground',
                                  )}
                                >
                                  {entry.origin === 'human_proposed'
                                    ? '本人推导决策'
                                    : '确认代理方案'}
                                </span>
                              )}
                              <span className="text-foreground/90 truncate">{entry.summary}</span>
                            </div>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-6 shrink-0 px-2 text-xs"
                              onClick={() => {
                                setEngPrompt('');
                                setEngThreadTarget(entry);
                              }}
                            >
                              <MessageSquarePlusIcon className="size-3" />
                              就此开串
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 4. 讨论串列表（置顶 + 近期） */}
          <section className="flex flex-col gap-3" aria-label="讨论串列表">
            <h2 className="text-sm font-medium">讨论串（{String(projectThreads.total)}）</h2>
            {projectThreads.total === 0 ? (
              <div className="text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center text-sm">
                还没有讨论串。在上方输入框写下第一个问题即可开始。
              </div>
            ) : (
              <ul className="bg-card divide-y rounded-xl border">
                {[...projectThreads.pinned, ...projectThreads.recents].map((s) => {
                  const pinned = isPinned(props.sidebarView, {
                    kind: 'session',
                    id: s.sessionId,
                  });
                  const isBusy = running[s.sessionId] === true;
                  return (
                    <li key={s.sessionId}>
                      <button
                        type="button"
                        data-testid="project-home-thread"
                        onClick={() => props.onOpenChat(s.sessionId)}
                        className="hover:bg-accent/50 flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors"
                      >
                        <div className="flex items-center gap-2">
                          {pinned && (
                            <PinIcon className="text-muted-foreground size-3.5 shrink-0" />
                          )}
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">
                            {s.title}
                          </span>
                          {s.spawnedFrom !== undefined && (
                            <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
                              <CornerUpRightIcon className="size-3" />
                              拆自 L{String(s.spawnedFrom.line)}
                            </span>
                          )}
                          {s.forkedFrom !== undefined && (
                            <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
                              <GitBranchIcon className="size-3" />
                              分叉 L{String(s.forkedFrom.line)}
                            </span>
                          )}
                          {s.mark === 'ended' && (
                            <span className="text-muted-foreground text-xs">历史归档</span>
                          )}
                          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                            {isBusy ? (
                              <LoaderIcon className="text-info-foreground size-3.5 animate-spin" />
                            ) : (
                              relativeTime(s.lastVisibleAt ?? s.lastAt ?? s.openedAt)
                            )}
                          </span>
                        </div>
                        {s.latestRouteNote !== undefined && s.latestRouteNote !== '' && (
                          <span className="text-muted-foreground flex items-center gap-1.5 truncate text-xs">
                            <MilestoneIcon className="size-3 shrink-0 opacity-70" />
                            {s.latestRouteNote}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* 5. 历史主对话只读归档入口 */}
          {home?.hasLegacyMainChat === true && (
            <div className="flex justify-start pt-2">
              <button
                type="button"
                data-testid="open-legacy-main"
                onClick={props.onOpenLegacy}
                className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-xs underline-offset-4 hover:underline"
              >
                <ArchiveIcon className="size-3.5" />
                查看早期项目主对话历史归档（只读）
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 绑定外部工程目录弹窗 */}
      {bindModal && (
        <Modal
          label="绑定本机外部工程目录"
          onClose={() => {
            if (!bindBusy) setBindModal(false);
          }}
          className="flex w-[min(30rem,92vw)] flex-col gap-4 p-5"
        >
          <h2 className="text-base font-semibold">绑定本机外部工程目录（只读）</h2>
          <p className="text-muted-foreground text-xs leading-relaxed">
            绑定后，本项目讨论串可只读查阅其中的原理图、网表、代码与{' '}
            <code>engineering-log.jsonl</code>（敏感密钥文件自动屏蔽，Studium
            永不改写外部工程文件）。
          </p>
          <div className="flex flex-col gap-2.5">
            <input
              autoFocus
              value={bindPath}
              onChange={(e) => setBindPath(e.target.value)}
              placeholder="本机路径，如 ~/CAD/eda/boost-800v"
              className="bg-card focus:border-primary/50 w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
            <input
              value={bindName}
              onChange={(e) => setBindName(e.target.value)}
              placeholder="简短别名（可选，默认取文件夹名）"
              className="bg-card focus:border-primary/50 w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={bindBusy}
              onClick={() => setBindModal(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={bindBusy || bindPath.trim() === ''}
              onClick={() => void submitBindDir()}
            >
              {bindBusy ? '正在绑定…' : '确认绑定'}
            </Button>
          </div>
        </Modal>
      )}

      {/* 从工程日志一键开串弹窗 */}
      {engThreadTarget !== undefined && (
        <Modal
          label="从工程日志开串"
          onClose={() => {
            if (!engBusy) setEngThreadTarget(undefined);
          }}
          className="flex w-[min(32rem,92vw)] flex-col gap-4 p-5"
        >
          <h2 className="text-base font-semibold">
            围绕 {engThreadTarget.dirName} L{String(engThreadTarget.line)} 开启讨论串
          </h2>
          <p className="text-muted-foreground bg-muted/50 rounded-lg border px-3 py-2 text-xs">
            [{engThreadTarget.kind}] {engThreadTarget.summary}
          </p>
          <textarea
            autoFocus
            rows={3}
            value={engPrompt}
            onChange={(e) => setEngPrompt(e.target.value)}
            placeholder="写下要验算或排障的问题（留空将自动带入该条记录发起分析）…"
            className="bg-card focus:border-primary/50 w-full rounded-xl border p-3 text-sm outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void startFromEngEntry();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={engBusy}
              onClick={() => setEngThreadTarget(undefined)}
            >
              取消
            </Button>
            <Button size="sm" disabled={engBusy} onClick={() => void startFromEngEntry()}>
              {engBusy ? '正在开启…' : '开启讨论串'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
