// 与核心通话：登录页或旧的 ?token= 链接提供口令，浏览器记住后自动登录。
import type {
  ListProjectsResponse,
  ListSessionsResponse,
  ProjectResponse,
  RecordsResponse,
  ServerEvent,
  MaterialListResponse,
  TocResponse,
  SectionResponse,
  SourceSearchResponse,
  ResolveCitationsResponse,
  ProjectMaterialsResponse,
  UploadsResponse,
  MineruTokenBody,
} from '../shared/protocol.ts';
import type {
  Engine,
  EngineSettings,
  ConnectionInput,
  ConversationModelSettings,
  ModelSelection,
} from '../shared/model-settings.ts';
import type { MessageQuote } from '../shared/records.ts';
import type { QuotaResponse, UsageResponse } from '../shared/usage.ts';
import type { SidebarActionRequest, SidebarResponse } from '../shared/sidebar.ts';
import type {
  ComponentActionRequest,
  ComponentErrorRequest,
  OldComponentsResponse,
} from '../shared/screen.ts';

function token(): string {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl !== null) {
    try {
      localStorage.setItem('studium-token', fromUrl);
    } catch {
      // 存不了（隐私窗口等）就只在这一页里有效
    }
    history.replaceState(null, '', location.pathname + location.hash);
    return fromUrl;
  }
  try {
    // 旧版存在 sessionStorage：同一标签页里升级后不用重新带口令
    return localStorage.getItem('studium-token') ?? sessionStorage.getItem('studium-token') ?? '';
  } catch {
    return '';
  }
}

let TOKEN = token();
export const ACCESS_DENIED = 'studium-access-denied';

export function hasAccessToken(): boolean {
  return TOKEN !== '';
}

/** 单独验证口令，不读取项目，也不发模型消息。 */
export async function checkAccessToken(value = TOKEN, signal?: AbortSignal): Promise<boolean> {
  const res = await fetch('/api/auth', {
    headers: { authorization: `Bearer ${value}` },
    signal: signal ?? AbortSignal.timeout(10_000),
  });
  if (res.status === 401) return false;
  if (!res.ok) throw new Error('暂时无法登录，请稍后重试。');
  return true;
}

export function saveAccessToken(value: string): void {
  TOKEN = value;
  try {
    localStorage.setItem('studium-token', value);
  } catch {
    // 浏览器不允许存储时仍可凭内存中的口令使用当前页面。
  }
}

function requireLogin(res: Response, usedToken: string): void {
  if (res.status === 401 && usedToken === TOKEN) window.dispatchEvent(new Event(ACCESS_DENIED));
}

/** 带口令调一个接口（练习等分出去的接口文件也用它）。 */
export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const usedToken = TOKEN;
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${usedToken}`);
  if (!headers.has('content-type') && !(init.body instanceof FormData))
    headers.set('content-type', 'application/json');
  const res = await fetch(`/api${path}`, {
    ...init,
    headers,
  });
  requireLogin(res, usedToken);
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `请求失败：${String(res.status)}`);
  return body;
}

/** img / iframe / 下载链接不能附加请求头，沿用核心的口令查询参数。path 相对 /api。 */
export function authenticatedUrl(path: string): string {
  const url = new URL(`/api${path}`, window.location.origin);
  url.searchParams.set('token', TOKEN);
  return `${url.pathname}${url.search}`;
}

/** 查询串：值为空的参数不带。 */
export function qs(params: Record<string, string | number | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.set(k, String(v));
  return u.toString();
}

const listeners = new Set<(e: ServerEvent) => void>();
let source: EventSource | undefined;
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
let connectionState: ConnectionState = navigator.onLine ? 'connecting' : 'offline';
const connectionListeners = new Set<() => void>();
const resyncListeners = new Set<() => void>();

export const getConnectionState = (): ConnectionState => connectionState;
export function subscribeConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

/** 重连和重新回到前台时，调用方从只读接口补齐视图。 */
export function subscribeResync(listener: () => void): () => void {
  resyncListeners.add(listener);
  return () => resyncListeners.delete(listener);
}

function setConnection(state: ConnectionState): void {
  if (state === connectionState) return;
  connectionState = state;
  for (const listener of connectionListeners) listener();
}

function resync(): void {
  for (const listener of resyncListeners) listener();
}

function connect(): void {
  source?.close();
  const current = new EventSource(authenticatedUrl('/events'));
  source = current;
  setConnection(navigator.onLine ? 'connecting' : 'offline');
  current.onopen = () => {
    if (source !== current) return;
    setConnection('connected');
    resync();
  };
  current.onerror = () => {
    if (source !== current) return;
    setConnection(navigator.onLine ? 'reconnecting' : 'offline');
  };
  current.onmessage = (m: MessageEvent<string>) => {
    if (source !== current) return;
    const e = JSON.parse(m.data) as ServerEvent;
    for (const listener of [...listeners]) listener(e);
  };
}

/** 手动重连也会在连接建立后补读，正在输入的草稿不受影响。 */
export function retryConnection(): void {
  if (listeners.size > 0) connect();
}

let lastForeground = 0;
function foreground(): void {
  if (document.visibilityState !== 'visible') return;
  if (!navigator.onLine) return;
  const now = Date.now();
  if (now - lastForeground < 250) return;
  lastForeground = now;
  if (source?.readyState !== EventSource.OPEN) retryConnection();
  else resync();
}

function offline(): void {
  // 短暂断网时浏览器可能仍把旧流标成 OPEN，恢复网络后不能复用这条连接。
  source?.close();
  setConnection('offline');
}

function watchConnection(add: boolean): void {
  const method = add ? 'addEventListener' : 'removeEventListener';
  window[method]('online', retryConnection);
  window[method]('offline', offline);
  window[method]('focus', foreground);
  window[method]('pageshow', foreground);
  document[method]('visibilitychange', foreground);
}

export const api = {
  modelSettings: () => call<EngineSettings>('/settings/models'),
  setEngine: (engine: Engine) =>
    call<EngineSettings>('/settings/models', { method: 'PUT', body: JSON.stringify({ engine }) }),
  setConnection: (engine: Engine, input: ConnectionInput) =>
    call<EngineSettings>(`/settings/models/${engine}/connection`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  accountAction: (engine: Engine, action: 'login' | 'logout' | 'cancel') =>
    call<EngineSettings>(`/settings/models/${engine}/${action}`, { method: 'POST' }),
  conversationModel: (id: string) =>
    call<ConversationModelSettings>(`/sessions/${id}/model-settings`),
  setConversationModel: (id: string, engine: Engine, selection: ModelSelection, revision: string) =>
    call<ConversationModelSettings>(`/sessions/${id}/model-settings`, {
      method: 'PUT',
      body: JSON.stringify({ engine, selection, revision }),
    }),
  listSessions: () => call<ListSessionsResponse>('/sessions'),
  // ── 额度与使用情况（W14） ──
  quota: () => call<QuotaResponse>('/quota'),
  usage: (projectId: string) => call<UsageResponse>(`/projects/${projectId}/usage`),
  projects: () => call<ListProjectsResponse>('/projects'),
  createProject: (title?: string) =>
    call<ProjectResponse>('/projects', {
      method: 'POST',
      body: JSON.stringify(title !== undefined ? { title } : {}),
    }),
  // ── 左栏：置顶、从列表删掉（只藏起来）、改名 ──
  sidebar: () => call<SidebarResponse>('/sidebar'),
  sidebarAct: (req: SidebarActionRequest) =>
    call<SidebarResponse>('/sidebar', { method: 'POST', body: JSON.stringify(req) }),
  /** from：只要这一行起（含）的记录（正本只追加，手上已有的不用再拿）。 */
  records: (id: string, signal?: AbortSignal, from?: number) =>
    call<RecordsResponse>(
      `/sessions/${id}/records${from !== undefined && from > 1 ? `?from=${String(from)}` : ''}`,
      signal !== undefined ? { signal } : {},
    ),
  /** 不是竖流开的旧学习只读看：每个组件最后一版。 */
  oldComponents: (loopId: string) => call<OldComponentsResponse>(`/sessions/${loopId}/screens`),
  /** 生成中途停止（W12 §4.4）。 */
  stop: (id: string) => call<object>(`/sessions/${id}/stop`, { method: 'POST', body: '{}' }),
  /** 停下后改自己刚发的那句、重新生成（W12 §4.4）。 */
  editLast: (id: string, text: string) =>
    call<object>(`/sessions/${id}/edit`, { method: 'POST', body: JSON.stringify({ text }) }),
  /** 学习者结束一个讨论串（W19，只是收起，说话就重开）。 */
  endThread: (id: string) => call<object>(`/sessions/${id}/end`, { method: 'POST', body: '{}' }),
  /** 删一个讨论串（W12 §4.3）。 */
  deleteThread: (id: string) =>
    call<object>(`/sessions/${id}/delete`, { method: 'POST', body: '{}' }),
  // ── 学习页：组件（会话/学习对话.md §11） ──
  screenAction: (loopId: string, body: ComponentActionRequest) =>
    call<object>(`/sessions/${loopId}/screens/action`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  screenError: (loopId: string, body: ComponentErrorRequest) =>
    call<object>(`/sessions/${loopId}/screens/error`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // ── 标准学习环境（W23） ──
  /** 页面小窗的地址前缀（带钥），后接 now/ 或 at-行号/ 再接路径。 */
  pageBase: (loopId: string) => call<{ base: string }>(`/sessions/${loopId}/page`),
  /** 页面改动在这个浏览器里应用了没有：先说收到，应用完交报错（页面工具写进结果）。 */
  pageApplied: (loopId: string, body: { line: number; received?: true; errors?: string[] }) =>
    call<object>(`/sessions/${loopId}/screens/applied`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  send: (
    id: string,
    text: string,
    /** 竖流学习页：选中页面上几处再说的（10-29 #74；11-05 #92 起可多处）。 */
    quotes?: MessageQuote[],
    images?: string[],
  ) =>
    call<object>(`/sessions/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        text,
        ...(quotes !== undefined && quotes.length > 0 ? { quotes } : {}),
        ...(images !== undefined && images.length > 0 ? { images } : {}),
      }),
    }),
  // ── 设置：新开的学习用哪种学习页（10-29 #74）──
  mineruToken: () => call<MineruTokenBody>('/settings/mineru-token'),
  setMineruToken: (token: string) =>
    call<MineruTokenBody>('/settings/mineru-token', {
      method: 'PUT',
      body: JSON.stringify({ token }),
    }),
  // ── 原文与出处 ──
  /** 各项目的资料；给了项目就标出哪些是这个项目的。 */
  materialList: (project?: string) =>
    call<MaterialListResponse>(`/sources/materials?${qs({ project })}`),
  toc: (material: string) => call<TocResponse>(`/sources/toc?${qs({ material })}`),
  section: (material: string, file: string, from?: number) =>
    call<SectionResponse>(`/sources/section?${qs({ material, file, from })}`),
  /** 给了项目：默认只搜本项目资料；all = 查全部项目的。 */
  search: (q: string, material?: string, limit?: number, project?: string, all?: boolean) =>
    call<SourceSearchResponse>(
      `/sources/search?${qs({ q, material, limit, project, all: all === true ? 1 : undefined })}`,
    ),
  citations: (text: string) =>
    call<ResolveCitationsResponse>('/sources/citations', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  // ── 资料范围：项目资料 ──
  materials: (projectId: string) =>
    call<ProjectMaterialsResponse>(`/projects/${projectId}/materials`),
  // ── 导入入口（工单 W9、W11）：上传、改判、改归属、重试、删、外部导入、项目说明 ──
  /** 上传一批文件（文件夹按相对路径传）；核心收下后分流，回这次每份分到了哪。 */
  upload: async (projectId: string, files: { file: File; path: string }[]) => {
    const form = new FormData();
    for (const f of files) form.append('files', f.file, f.file.name);
    form.append('paths', JSON.stringify(files.map((f) => f.path)));
    const usedToken = TOKEN;
    const res = await fetch(`/api/projects/${projectId}/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${usedToken}` },
      body: form,
    });
    requireLogin(res, usedToken);
    const body = (await res.json()) as UploadsResponse & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `上传失败：${String(res.status)}`);
    return body;
  },
  reroute: (projectId: string, upload: string, file: string, to: '资料' | '学过的') =>
    call<UploadsResponse>(`/projects/${projectId}/uploads/reroute`, {
      method: 'POST',
      body: JSON.stringify({ upload, file, to }),
    }),
  /** 改一份资料归谁（W11 §2）：回本项目上传的现状。 */
  setMaterialOwner: (projectId: string, material: string, owner: 'learner' | 'project') =>
    call<UploadsResponse>(
      `/projects/${projectId}/materials/${encodeURIComponent(material)}/owner`,
      { method: 'POST', body: JSON.stringify({ owner }) },
    ),
  // ── 学过的记录 ──
  /** 订阅事件：整页共用一条事件连接（浏览器对同一地址的长连接数有限），最后一个退订时关掉。 */
  events(onEvent: (e: ServerEvent) => void): () => void {
    listeners.add(onEvent);
    if (source === undefined) {
      watchConnection(true);
      connect();
    }
    return () => {
      listeners.delete(onEvent);
      if (listeners.size === 0) {
        source?.close();
        source = undefined;
        watchConnection(false);
      }
    };
  },
};
