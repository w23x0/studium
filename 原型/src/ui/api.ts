// 与核心通话：登录页或 ?token= 链接提供口令，浏览器记住后自动登录。
import type {
  CreateThreadRequest,
  CreateThreadResponse,
  ListProjectsResponse,
  ListSessionsResponse,
  MaterialListResponse,
  MineruTokenBody,
  ProjectHomeResponse,
  ProjectInstructionsResponse,
  ProjectMaterialsResponse,
  ProjectResponse,
  RecordsResponse,
  ResolveCitationsResponse,
  SectionResponse,
  ServerEvent,
  SessionSummary,
  SourceSearchResponse,
  TocResponse,
  UploadsResponse,
} from '../shared/protocol.ts';
import type {
  ConnectionInput,
  ConversationModelSettings,
  EngineSettings,
  ModelSelection,
} from '../shared/model-settings.ts';
import type { MessageQuote } from '../shared/records.ts';
import type { QuotaResponse, UsageResponse } from '../shared/usage.ts';
import type { SidebarActionRequest, SidebarResponse } from '../shared/sidebar.ts';

function token(): string {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl !== null) {
    try {
      localStorage.setItem('studium-token', fromUrl);
    } catch {
      // 隐私窗口仅本页有效
    }
    history.replaceState(null, '', location.pathname + location.hash);
    return fromUrl;
  }
  try {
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
    // 浏览器不允许存储时凭内存口令使用
  }
}

function requireLogin(res: Response, usedToken: string): void {
  if (res.status === 401 && usedToken === TOKEN) window.dispatchEvent(new Event(ACCESS_DENIED));
}

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const usedToken = TOKEN;
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${usedToken}`);
  if (!headers.has('content-type') && !(init.body instanceof FormData)) {
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(`/api${path}`, {
    ...init,
    headers,
  });
  requireLogin(res, usedToken);
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `请求失败：${String(res.status)}`);
  return body;
}

/** img / 下载链接附加口令查询参数。path 相对 /api。 */
export function authenticatedUrl(path: string): string {
  const url = new URL(`/api${path}`, window.location.origin);
  url.searchParams.set('token', TOKEN);
  return `${url.pathname}${url.search}`;
}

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
  setConnection: (input: ConnectionInput) =>
    call<EngineSettings>('/settings/models/connection', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  accountAction: (action: 'login' | 'logout') =>
    call<EngineSettings>(`/settings/models/${action}`, { method: 'POST' }),
  conversationModel: (id: string) =>
    call<ConversationModelSettings>(`/sessions/${id}/model-settings`),
  setConversationModel: (id: string, selection: ModelSelection, revision: string) =>
    call<ConversationModelSettings>(`/sessions/${id}/model-settings`, {
      method: 'PUT',
      body: JSON.stringify({ selection, revision }),
    }),
  listSessions: () => call<ListSessionsResponse>('/sessions'),
  quota: () => call<QuotaResponse>('/quota'),
  usage: (projectId: string) => call<UsageResponse>(`/projects/${projectId}/usage`),
  projects: () => call<ListProjectsResponse>('/projects'),
  createProject: (title?: string) =>
    call<ProjectResponse>('/projects', {
      method: 'POST',
      body: JSON.stringify(title !== undefined ? { title } : {}),
    }),
  projectHome: (projectId: string) =>
    call<ProjectHomeResponse>(`/projects/${encodeURIComponent(projectId)}/home`),
  globalInstructions: () => call<ProjectInstructionsResponse>('/global-instructions'),
  saveGlobalInstructions: (text: string, expectedLine?: number) =>
    call<ProjectInstructionsResponse>('/global-instructions', {
      method: 'PUT',
      body: JSON.stringify({
        text,
        ...(expectedLine !== undefined ? { expectedLine } : {}),
      }),
    }),
  createThread: (req: CreateThreadRequest) =>
    call<CreateThreadResponse>('/threads', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  assignThread: (sessionId: string, projectId: string) =>
    call<{ session: SessionSummary }>(`/sessions/${encodeURIComponent(sessionId)}/assign`, {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    }),
  undoInstructions: (sessionId: string, line: number) =>
    call<{ scope: 'global' | 'project'; instructions: ProjectInstructionsResponse }>(
      `/sessions/${encodeURIComponent(sessionId)}/undo-instructions`,
      {
        method: 'POST',
        body: JSON.stringify({ line }),
      },
    ),
  sidebar: () => call<SidebarResponse>('/sidebar'),
  sidebarAct: (req: SidebarActionRequest) =>
    call<SidebarResponse>('/sidebar', { method: 'POST', body: JSON.stringify(req) }),
  records: (id: string, signal?: AbortSignal, from?: number) =>
    call<RecordsResponse>(
      `/sessions/${id}/records${from !== undefined && from > 1 ? `?from=${String(from)}` : ''}`,
      signal !== undefined ? { signal } : {},
    ),
  stop: (id: string) => call<object>(`/sessions/${id}/stop`, { method: 'POST', body: '{}' }),
  editLast: (id: string, text: string) =>
    call<object>(`/sessions/${id}/edit`, { method: 'POST', body: JSON.stringify({ text }) }),
  deleteThread: (id: string) =>
    call<object>(`/sessions/${id}/delete`, { method: 'POST', body: '{}' }),
  send: (id: string, text: string, quotes?: MessageQuote[], images?: string[]) =>
    call<object>(`/sessions/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        text,
        ...(quotes !== undefined && quotes.length > 0 ? { quotes } : {}),
        ...(images !== undefined && images.length > 0 ? { images } : {}),
      }),
    }),
  mineruToken: () => call<MineruTokenBody>('/settings/mineru-token'),
  setMineruToken: (token: string) =>
    call<MineruTokenBody>('/settings/mineru-token', {
      method: 'PUT',
      body: JSON.stringify({ token }),
    }),
  materialList: (project?: string) =>
    call<MaterialListResponse>(`/sources/materials?${qs({ project })}`),
  toc: (material: string) => call<TocResponse>(`/sources/toc?${qs({ material })}`),
  section: (material: string, file: string, from?: number) =>
    call<SectionResponse>(`/sources/section?${qs({ material, file, from })}`),
  search: (q: string, material?: string, limit?: number, project?: string, all?: boolean) =>
    call<SourceSearchResponse>(
      `/sources/search?${qs({ q, material, limit, project, all: all === true ? 1 : undefined })}`,
    ),
  citations: (text: string) =>
    call<ResolveCitationsResponse>('/sources/citations', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  materials: (projectId: string) =>
    call<ProjectMaterialsResponse>(`/projects/${projectId}/materials`),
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
  setMaterialOwner: (projectId: string, material: string, owner: 'learner' | 'project') =>
    call<UploadsResponse>(
      `/projects/${projectId}/materials/${encodeURIComponent(material)}/owner`,
      { method: 'POST', body: JSON.stringify({ owner }) },
    ),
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
