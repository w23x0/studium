import {
  BookOpenIcon,
  EllipsisIcon,
  FileTextIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  Trash2Icon,
  UsersIcon,
} from 'lucide-react';
import type { ProjectMaterialView, ProjectSummary } from '../../../shared/protocol.ts';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu.tsx';
import { usePanel } from '../../panel.ts';
import { cn } from '../../lib/utils.ts';
import { ownerText, projectTime, sourceLabel } from './project-format.ts';

export type MaterialAction = 'owner' | 'classify' | 'delete';

export function MaterialRow(props: {
  material: ProjectMaterialView;
  projects: ProjectSummary[];
  busy: boolean;
  onAction: (action: MaterialAction) => void;
  onRetry: () => void;
  onOpenOriginal?: ((material: string) => void) | undefined;
}) {
  const { material: m } = props;
  const panel = usePanel();
  const problem =
    m.missing === true ||
    m.status === '失败' ||
    m.status === '部分可用' ||
    (m.problems?.length ?? 0) > 0;
  const processing = m.status === '处理中';
  const classifying = m.classificationPending === true;
  const kind =
    m.learned?.channel === '对话记录' ? '外部学习对话' : m.learned ? '学习笔记' : '参考资料';
  return (
    <article
      className="flex min-w-0 gap-3 border-b py-5 last:border-b-0"
      data-testid="project-material"
    >
      <span className="text-muted-foreground bg-accent mt-0.5 hidden size-10 shrink-0 items-center justify-center rounded-lg sm:flex">
        {m.learned ? <FileTextIcon className="size-5" /> : <BookOpenIcon className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <button
            type="button"
            className="hover:text-primary min-w-0 flex-1 text-left text-base font-medium break-words"
            disabled={m.missing === true}
            onClick={() => panel.show({ kind: 'materials', material: m.material })}
          >
            {m.title || '未命名资料'}
          </button>
          <Menu>
            <MenuTrigger
              className="text-muted-foreground hover:bg-accent -mt-2 -mr-2 flex size-10 shrink-0 items-center justify-center rounded-lg"
              aria-label={`管理${m.title || '这份资料'}`}
              disabled={props.busy}
            >
              <EllipsisIcon className="size-5" />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-44">
              <MenuItem
                className="pointer-coarse:min-h-10"
                disabled={processing || m.missing === true}
                onClick={() => props.onAction('classify')}
              >
                <FileTextIcon /> 修改分类
              </MenuItem>
              <MenuItem
                className="pointer-coarse:min-h-10"
                disabled={m.missing === true}
                onClick={() => props.onAction('owner')}
              >
                <UsersIcon /> 谁能使用
              </MenuItem>
              {problem && !processing && m.missing !== true && (
                <MenuItem className="pointer-coarse:min-h-10" onClick={props.onRetry}>
                  <RefreshCwIcon /> 重新处理
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem
                className="pointer-coarse:min-h-10"
                destructive
                onClick={() => props.onAction('delete')}
              >
                <Trash2Icon /> 删除资料
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
        <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5">
          <span>{classifying ? '正在确认分类' : kind}</span>
          <span aria-hidden="true">·</span>
          <span className="break-words">{ownerText(m.owner, props.projects)}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 text-xs',
              problem ? 'text-destructive-foreground' : 'text-muted-foreground',
            )}
          >
            {processing && <LoaderCircleIcon className="size-3.5 animate-spin" />}
            {m.missing === true
              ? '文件找不到了'
              : processing
                ? '处理中'
                : m.status === '部分可用'
                  ? '部分可用'
                  : problem
                    ? '有问题'
                    : m.status === '可用'
                      ? '可用'
                      : '状态待确认'}
          </span>
          {m.missing !== true && (
            <button
              type="button"
              className="text-info-foreground underline-offset-4 hover:underline"
              onClick={() => panel.show({ kind: 'materials', material: m.material })}
            >
              阅读
            </button>
          )}
          {props.onOpenOriginal !== undefined && (
            <button
              type="button"
              className="text-info-foreground underline-offset-4 hover:underline"
              onClick={() => props.onOpenOriginal?.(m.material)}
            >
              看原件
            </button>
          )}
          {problem && !processing && m.missing !== true && (
            <button
              type="button"
              className="text-info-foreground underline-offset-4 hover:underline disabled:opacity-50"
              disabled={props.busy}
              onClick={props.onRetry}
            >
              重新处理
            </button>
          )}
        </div>
        {m.problems !== undefined && m.problems.length > 0 && (
          <div className="text-destructive-foreground mt-1 text-sm leading-relaxed break-words">
            {m.problems.map((text, index) => (
              <p key={`${index}:${text}`}>{text}</p>
            ))}
          </div>
        )}
        {classifying && (
          <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
            正在判断它是参考资料还是学习经历。分类完成后可修改，使用范围可随时调整。
          </p>
        )}
        {m.learned !== undefined && !classifying && (
          <p className="text-muted-foreground mt-1 text-xs">
            用于了解你以前的学习经历，不直接当作已经掌握。
          </p>
        )}
        <details className="text-muted-foreground mt-2 text-xs">
          <summary className="w-fit cursor-pointer py-1">来源与时间</summary>
          <div className="mt-1 flex flex-col gap-1.5 break-words">
            <p>来源：{sourceLabel(m.origin)}</p>
            <p>导入于 {projectTime(m.addedAt)}</p>
            {m.fetchedAt && m.fetchedAt !== m.addedAt && (
              <p>最近处理于 {projectTime(m.fetchedAt)}</p>
            )}
          </div>
        </details>
      </div>
    </article>
  );
}
