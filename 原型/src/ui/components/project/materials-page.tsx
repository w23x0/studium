import { useState, type ReactNode } from 'react';
import { BookOpenIcon, RefreshCwIcon, SearchIcon } from 'lucide-react';
import type { ProjectMaterialView, UploadItemView } from '../../../shared/protocol.ts';
import { api } from '../../api.ts';
import { projectApi } from '../../api-project.ts';
import { cn } from '../../lib/utils.ts';
import { usePanel } from '../../panel.ts';
import { Button } from '../ui/button.tsx';
import { MaterialDialog, type MaterialChange } from './material-dialog.tsx';
import { MaterialRow, type MaterialAction } from './material-row.tsx';
import { ProjectUpload } from './upload-input.tsx';
import { useMaterials } from './use-materials.ts';
import { projectTime } from './project-format.ts';

interface MaterialsPageProps {
  projectId: string;
  header: ReactNode;
  onOpenOriginal?: ((material: string) => void) | undefined;
}

export function ProjectMaterialsPage(props: MaterialsPageProps) {
  return <MaterialsPageContent key={props.projectId} {...props} />;
}

const FILTERS = [
  { value: 'all', title: '全部' },
  { value: 'reference', title: '参考资料' },
  { value: 'learned', title: '学过的材料' },
  { value: 'problem', title: '有问题' },
] as const;
type Filter = (typeof FILTERS)[number]['value'];
const hasProblem = (m: ProjectMaterialView) =>
  m.missing === true ||
  m.status === '失败' ||
  m.status === '部分可用' ||
  (m.problems?.length ?? 0) > 0;

function MaterialsPageContent(props: MaterialsPageProps) {
  const { projectId } = props;
  const { data, error, refreshing, reload, processing } = useMaterials(projectId);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [dialog, setDialog] = useState<{ action: MaterialAction; material: ProjectMaterialView }>();
  const [historyCount, setHistoryCount] = useState(20);
  const materials = data?.materials ?? [];
  const visible = materials
    .filter(
      (m) =>
        (filter === 'all' ||
          (filter === 'learned'
            ? m.learned !== undefined
            : filter === 'reference'
              ? m.learned === undefined
              : hasProblem(m))) &&
        m.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  const unlanded = data?.uploads.filter((u) => u.material === undefined) ?? [];
  const apply = async (operation: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setActionError('');
    try {
      await operation();
      setNotice(message);
      await reload();
    } finally {
      setBusy(false);
    }
  };
  const change = async (edit: MaterialChange) => {
    if (dialog === undefined) return;
    const material = dialog.material.material;
    if (edit.kind === 'delete')
      await apply(() => projectApi.remove(projectId, material), '资料已移除，已有引用保留。');
    else if (edit.kind === 'classify')
      await apply(
        () => projectApi.classify(projectId, material, edit.to),
        '分类已修改，原件与使用范围保留。',
      );
    else
      await apply(() => projectApi.setOwner(projectId, material, edit.owner), '使用范围已更新。');
  };
  const retry = (m: ProjectMaterialView) => {
    void apply(() => projectApi.retry(projectId, m.material), `正在重新处理「${m.title}」。`).catch(
      (e: unknown) => setActionError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="project-materials-page">
      {props.header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-(--gutter) pt-2 pb-16 sm:pt-10 md:pt-6">
          <div className="mb-6 flex items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight max-md:sr-only">资料</h1>
              <p className="text-muted-foreground mt-2 max-w-xl text-sm leading-relaxed max-md:mt-0">
                配着学的参考资料，以及你以前的笔记和学习记录。
              </p>
            </div>
            <Button
              variant="ghost"
              className="shrink-0"
              disabled={refreshing}
              onClick={() => void reload()}
              aria-label="刷新资料"
            >
              <RefreshCwIcon className={cn(refreshing && 'animate-spin')} />
              <span className="hidden sm:inline">刷新</span>
            </Button>
          </div>
          <ProjectUpload
            busy={busy}
            onUpload={async (files) => {
              await apply(async () => {
                const result = await api.upload(projectId, files);
                const failed = result.items.filter((item) => item.problem !== undefined).length;
                setFilter('all');
                setQuery('');
                if (failed > 0) setActionError(`${failed} 份未能导入，原因见下方。`);
              }, '文件已收下。处理进度和分类会在这里更新。');
            }}
          />
          {(notice || error || actionError) && (
            <div className="mt-4 flex flex-col gap-1 text-sm leading-relaxed" aria-live="polite">
              {notice && <p className="text-muted-foreground">{notice}</p>}
              {(error || actionError) && (
                <p role="alert" className="text-destructive-foreground break-words">
                  {actionError || error}
                </p>
              )}
            </div>
          )}
          {unlanded.length > 0 && (
            <section className="mt-6 border-b pb-5" aria-label="尚未导入的上传">
              <h2 className="mb-3 text-sm font-medium">尚未导入的文件</h2>
              <div className="flex flex-col gap-3">
                {unlanded.map((item) => (
                  <div key={`${item.upload}:${item.file}`} className="text-sm break-words">
                    <p className="font-medium">{item.file}</p>
                    <p
                      className={cn(
                        'mt-1 text-xs leading-relaxed',
                        item.problem ? 'text-destructive-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {item.problem || '等待处理，稍后会自动更新。'}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
          <div className="mt-7 flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-x-1 gap-y-2" aria-label="筛选资料">
              {FILTERS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={filter === item.value}
                  className={cn(
                    'h-8 rounded-md px-3 text-sm transition-colors pointer-coarse:min-h-10',
                    filter === item.value
                      ? 'bg-accent text-foreground font-medium'
                      : 'text-muted-foreground hover:bg-accent/60',
                  )}
                  onClick={() => setFilter(item.value)}
                >
                  {item.title}
                </button>
              ))}
            </div>
            {materials.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="bg-card flex pointer-coarse:min-h-10 w-full max-w-xs items-center gap-2 rounded-lg border px-3">
                  <SearchIcon className="text-muted-foreground size-4 shrink-0" />
                  <input
                    aria-label="搜索资料名称"
                    className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
                    placeholder="找一份资料…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <p className="text-muted-foreground text-xs">
                  {materials.length} 份资料{processing && ' · 处理进度自动更新'}
                </p>
              </div>
            )}
          </div>
          {data === undefined ? (
            <p className="text-muted-foreground py-10 text-sm">
              {error ? '资料暂时没有读出来，可点右上角刷新。' : '正在读取资料…'}
            </p>
          ) : visible.length === 0 ? (
            <div className="text-muted-foreground flex flex-col items-center gap-3 py-14 text-center">
              <BookOpenIcon className="size-7 opacity-60" />
              <p className="text-sm">
                {materials.length === 0
                  ? '还没有资料。需要时，把自己的材料放进来。'
                  : '没有找到符合条件的资料。'}
              </p>
              {(filter !== 'all' || query !== '') && (
                <Button
                  variant="ghost"
                  className=""
                  onClick={() => {
                    setFilter('all');
                    setQuery('');
                  }}
                >
                  查看全部资料
                </Button>
              )}
            </div>
          ) : (
            <div className="mt-3">
              {visible.map((m) => (
                <MaterialRow
                  key={m.material}
                  material={m}
                  projects={data.projects}
                  busy={busy}
                  onAction={(action) => setDialog({ action, material: m })}
                  onRetry={() => retry(m)}
                  onOpenOriginal={props.onOpenOriginal}
                />
              ))}
            </div>
          )}
          {data !== undefined && data.uploads.length > 0 && (
            <details className="mt-6 border-t pt-5">
              <summary className="text-muted-foreground cursor-pointer py-2 text-sm">
                上传记录 · {data.uploads.length} 份
              </summary>
              <div className="mt-3 divide-y">
                {data.uploads.slice(0, historyCount).map((item) => (
                  <UploadHistoryRow
                    key={`${item.upload}:${item.file}`}
                    item={item}
                    material={materials.find((m) => m.material === item.material)}
                  />
                ))}
              </div>
              {historyCount < data.uploads.length && (
                <Button
                  variant="ghost"
                  className="mt-3 h-10"
                  onClick={() => setHistoryCount((n) => n + 20)}
                >
                  更早的上传
                </Button>
              )}
            </details>
          )}
        </div>
      </div>
      {dialog !== undefined && data !== undefined && (
        <MaterialDialog
          key={`${dialog.action}:${dialog.material.material}`}
          action={dialog.action}
          material={dialog.material}
          projectId={projectId}
          projects={data.projects}
          onClose={() => setDialog(undefined)}
          onApply={change}
        />
      )}
    </div>
  );
}

function UploadHistoryRow(props: {
  item: UploadItemView;
  material: ProjectMaterialView | undefined;
}) {
  const { item, material } = props;
  const panel = usePanel();
  return (
    <div className="flex min-w-0 flex-col gap-1 py-3 text-sm">
      {material !== undefined ? (
        <button
          type="button"
          className="hover:text-primary min-h-9 text-left break-words"
          onClick={() => panel.show({ kind: 'materials', material: material.material })}
        >
          {item.file}
        </button>
      ) : (
        <p className="break-words">{item.file}</p>
      )}
      <p className="text-muted-foreground text-xs leading-relaxed">
        {projectTime(item.at)} ·{' '}
        {material
          ? material.learned
            ? '学过的材料'
            : '参考资料'
          : item.problem
            ? '未导入'
            : item.material
              ? '当前不在本项目的资料列表中'
              : '等待处理'}
      </p>
      {item.problem && (
        <p className="text-destructive-foreground text-xs break-words">{item.problem}</p>
      )}
    </div>
  );
}
