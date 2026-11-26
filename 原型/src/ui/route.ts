// 地址里的“我在哪”（界面说明 §1.1）：刷新、浏览器后退都回到原处。口令在查询串里，页面位置放在 # 后面。
// #/projects 全部项目 · #/new 新建项目 · #/p/<项目>/c/<对话> 某个对话（主对话的 id 就是项目 id）；
// 旧书签 #/p/<项目>（10-29 前的项目页，已去掉）进项目对话。#/usage 用量 · #/settings 设置（手机版底部的两个标签，宽屏也能打开）· #/settings/appearance 外观。

export type Route =
  | { page: 'projects' }
  | { page: 'new' }
  | { page: 'usage' }
  | { page: 'settings' }
  | { page: 'appearance' }
  | { page: 'chat'; projectId: string; current: string }
  | { page: 'threads' | 'materials' | 'instructions'; projectId: string };

export function parseRoute(hash: string): Route | undefined {
  const parts = hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter((p) => p !== '')
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return '';
      }
    });
  if (parts[0] === 'projects') return { page: 'projects' };
  if (parts[0] === 'new') return { page: 'new' };
  if (parts[0] === 'usage') return { page: 'usage' };
  if (parts[0] === 'settings')
    return parts[1] === 'appearance' ? { page: 'appearance' } : { page: 'settings' };
  if (parts[0] === 'p' && parts[1] !== undefined) {
    if (parts[2] === 'threads' || parts[2] === 'materials' || parts[2] === 'instructions')
      return { page: parts[2], projectId: parts[1] };
    if (parts[2] === 'c' && parts[3] !== undefined) {
      return { page: 'chat', projectId: parts[1], current: parts[3] };
    }
    return { page: 'chat', projectId: parts[1], current: parts[1] };
  }
  return undefined;
}

export function formatRoute(r: Route): string {
  const e = encodeURIComponent;
  switch (r.page) {
    case 'projects':
      return '#/projects';
    case 'new':
      return '#/new';
    case 'usage':
      return '#/usage';
    case 'settings':
      return '#/settings';
    case 'appearance':
      return '#/settings/appearance';
    case 'threads':
    case 'materials':
    case 'instructions':
      return `#/p/${e(r.projectId)}/${r.page}`;
    case 'chat':
      return `#/p/${e(r.projectId)}/c/${e(r.current)}`;
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  return formatRoute(a) === formatRoute(b);
}
