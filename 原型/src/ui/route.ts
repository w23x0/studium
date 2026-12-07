// 地址路由：
// #/projects 全部项目与随手快问 · #/new 新建项目 · #/usage 用量 · #/settings 设置 · #/settings/appearance 外观
// #/p/<项目> 纯确定性项目主页（Project Home） · #/p/<项目>/legacy 旧版主对话只读归档
// #/p/<项目>/c/<讨论串> 项目内的通用学习讨论串 · #/c/<讨论串> 未归属项目的随手快问串
// #/p/<项目>/materials 资料 · #/p/<项目>/instructions 长期说明

export type Route =
  | { page: 'projects' }
  | { page: 'new' }
  | { page: 'usage' }
  | { page: 'settings' }
  | { page: 'appearance' }
  | { page: 'home'; projectId: string }
  | { page: 'legacy'; projectId: string }
  | { page: 'chat'; projectId?: string; current: string }
  | { page: 'materials' | 'instructions'; projectId: string };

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
  if (parts[0] === 'settings') {
    return parts[1] === 'appearance' ? { page: 'appearance' } : { page: 'settings' };
  }
  if (parts[0] === 'c' && parts[1] !== undefined && parts[1] !== '') {
    return { page: 'chat', current: parts[1] };
  }
  if (parts[0] === 'p' && parts[1] !== undefined && parts[1] !== '') {
    const projectId = parts[1];
    if (parts[2] === 'materials' || parts[2] === 'instructions') {
      return { page: parts[2], projectId };
    }
    if (parts[2] === 'legacy') {
      return { page: 'legacy', projectId };
    }
    if (parts[2] === 'c' && parts[3] !== undefined && parts[3] !== '') {
      // 旧链接 #/p/<id>/c/<id> 自动跳到确定性项目主页
      if (parts[3] === projectId) return { page: 'home', projectId };
      return { page: 'chat', projectId, current: parts[3] };
    }
    return { page: 'home', projectId };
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
    case 'home':
      return `#/p/${e(r.projectId)}`;
    case 'legacy':
      return `#/p/${e(r.projectId)}/legacy`;
    case 'materials':
    case 'instructions':
      return `#/p/${e(r.projectId)}/${r.page}`;
    case 'chat':
      return r.projectId !== undefined && r.projectId !== ''
        ? `#/p/${e(r.projectId)}/c/${e(r.current)}`
        : `#/c/${e(r.current)}`;
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  return formatRoute(a) === formatRoute(b);
}
