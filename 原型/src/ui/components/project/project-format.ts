import type { MaterialOwner, ProjectSummary } from '../../../shared/protocol.ts';

export function projectTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function ownerText(owner: MaterialOwner | undefined, projects: ProjectSummary[]): string {
  if (owner === undefined) return '使用范围待确认';
  if (owner.kind === 'learner') return '所有项目可用';
  const names = owner.projects.map(
    (id) => projects.find((p) => p.mainSessionId === id)?.title || '其他项目',
  );
  return names.length > 0 ? `用于 ${names.join('、')}` : '尚未指定项目';
}

export function sourceLabel(origin: string | undefined): string {
  if (!origin) return '上传文件';
  if (/^https?:\/\//i.test(origin)) return origin;
  return origin.split(/[\\/]/).filter(Boolean).at(-1) || '上传文件';
}
