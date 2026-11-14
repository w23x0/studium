// 驱动工具的 HTTP 客户端：一个 Studium 核心（正式服务或副本）上的全部动作。命令行（scripts/drive.ts）用它，
// 以后要包成 MCP 也直接包这一层。接口与类型：界面那套在 src/shared/protocol.ts，驱动多出来的在 protocol-drive.ts。
import type {
  ConversationModelSettings,
  EngineSettings,
  Engine,
  ModelSelection,
} from '../../src/shared/model-settings.ts';
import type {
  DrivePageResponse,
  DriveTranscriptResponse,
  DriveWaitResponse,
} from '../../src/shared/protocol-drive.ts';
import type {
  ListProjectsResponse,
  ListSessionsResponse,
  ProjectResponse,
  RecordsResponse,
  SessionSummary,
} from '../../src/shared/protocol.ts';
import type { MessageQuote } from '../../src/shared/records.ts';

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** 一次等待请求最多等多久（核心那边也封顶 240 秒）；更久的分几次。 */
const WAIT_CHUNK_MS = 200_000;

export class Client {
  constructor(
    readonly url: string,
    private readonly token: string,
  ) {}

  /** 核心在不在、口令对不对。 */
  async ping(): Promise<boolean> {
    try {
      await this.call('GET', '/auth');
      return true;
    } catch (e) {
      if (e instanceof DriveError && e.status === undefined) return false;
      throw e;
    }
  }

  // ── 项目与会话 ──

  async projects(): Promise<ListProjectsResponse['projects']> {
    return (await this.call<ListProjectsResponse>('GET', '/projects')).projects;
  }

  async createProject(title?: string): Promise<string> {
    const body = title !== undefined ? { title } : {};
    return (await this.call<ProjectResponse>('POST', '/projects', body)).mainSessionId;
  }

  async sessions(): Promise<SessionSummary[]> {
    return (await this.call<ListSessionsResponse>('GET', '/sessions')).sessions;
  }

  async records(id: string, from = 1): Promise<RecordsResponse> {
    return this.call<RecordsResponse>('GET', `/sessions/${e(id)}/records?from=${String(from)}`);
  }

  async transcript(id: string, from = 1): Promise<DriveTranscriptResponse> {
    return this.call('GET', `/sessions/${e(id)}/transcript?from=${String(from)}`);
  }

  async page(id: string, line?: number): Promise<DrivePageResponse> {
    const q = line !== undefined ? `?line=${String(line)}` : '';
    return this.call('GET', `/sessions/${e(id)}/page-content${q}`);
  }

  // ── 动作（同界面） ──

  async say(id: string, text: string, quotes?: MessageQuote[]): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/messages`, {
      text,
      ...(quotes !== undefined && quotes.length > 0 ? { quotes } : {}),
    });
  }

  async stop(id: string): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/stop`, {});
  }

  async edit(id: string, text: string): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/edit`, { text });
  }

  async end(id: string): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/end`, {});
  }

  async remove(id: string): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/delete`, {});
  }

  /** 学习者在页面组件上的操作（同底座里 window.studium 发的）。 */
  async act(id: string, component: string, text: string): Promise<void> {
    await this.call('POST', `/sessions/${e(id)}/screens/action`, { component, text });
  }

  // ── 模型 ──

  async engine(): Promise<EngineSettings> {
    return this.call('GET', '/settings/models');
  }

  async setEngine(engine: Engine): Promise<EngineSettings> {
    return this.call('PUT', '/settings/models', { engine });
  }

  async modelOf(id: string): Promise<ConversationModelSettings> {
    return this.call('GET', `/sessions/${e(id)}/model-settings`);
  }

  async setModel(id: string, selection: ModelSelection): Promise<ConversationModelSettings> {
    const now = await this.modelOf(id);
    return this.call('PUT', `/sessions/${e(id)}/model-settings`, {
      engine: now.engine,
      selection,
      revision: now.connection.revision,
    });
  }

  // ── 等待 ──

  /** 等项目安静（所有对话停下、没有在传的话；tidy = 连记忆整理一起等）。timeoutMs 可以超过单次请求上限。 */
  async wait(
    project: string,
    o: { timeoutMs: number; settleMs?: number; tidy?: boolean },
  ): Promise<DriveWaitResponse> {
    const t0 = Date.now();
    for (;;) {
      const left = Math.max(0, o.timeoutMs - (Date.now() - t0));
      const q = new URLSearchParams({ timeout: String(Math.min(left, WAIT_CHUNK_MS)) });
      if (o.settleMs !== undefined) q.set('settle', String(o.settleMs));
      if (o.tidy === true) q.set('tidy', '1');
      const r = await this.call<DriveWaitResponse>('GET', `/projects/${e(project)}/wait?${q}`);
      if (r.idle || Date.now() - t0 >= o.timeoutMs) return { ...r, waitedMs: Date.now() - t0 };
    }
  }

  /** 会话所在项目的主对话 id。 */
  async projectOf(id: string): Promise<string> {
    const all = await this.sessions();
    const byId = new Map(all.map((s) => [s.sessionId, s]));
    let cur = byId.get(id);
    if (cur === undefined) throw new DriveError(`没有这个会话（或已删）：${id}`);
    for (let i = 0; i < 8 && cur.parent !== undefined; i++) {
      const up = byId.get(cur.parent);
      if (up === undefined) break;
      cur = up;
    }
    if (cur.kind !== 'main') throw new DriveError(`${id} 没挂在项目下`);
    return cur.sessionId;
  }

  /** 按 id 前缀、末尾的随机串或标题找会话（唯一才算）。 */
  async resolve(ref: string): Promise<SessionSummary> {
    const all = await this.sessions();
    const exact = all.find((s) => s.sessionId === ref);
    if (exact !== undefined) return exact;
    const hits = all.filter(
      (s) => s.sessionId.startsWith(ref) || s.sessionId.endsWith(ref) || s.title === ref,
    );
    if (hits.length === 1 && hits[0] !== undefined) return hits[0];
    if (hits.length === 0) throw new DriveError(`没找到会话：${ref}`);
    throw new DriveError(
      `“${ref}”对上 ${String(hits.length)} 个会话：\n${hits.map((s) => `  ${s.sessionId}「${s.title}」`).join('\n')}`,
    );
  }

  /** 页面地址（带口令，浏览器打开就进这个对话）。 */
  uiUrl(project: string, session: string): string {
    return `${this.url}/?token=${encodeURIComponent(this.token)}#/p/${e(project)}/c/${e(session)}`;
  }

  /** SSE 事件流（/api/events）。 */
  async events(signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(`${this.url}/api/events`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal,
    });
    if (!res.ok || res.body === null) throw new DriveError(`事件流打不开：${String(res.status)}`);
    return res.body;
  }

  private async call<T = unknown>(method: string, path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url}/api${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new DriveError(
        `连不上核心 ${this.url}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // 不是 JSON 的报错（代理页等）：原样给出
      }
      throw new DriveError(`${method} ${path} → ${String(res.status)}：${msg}`, res.status);
    }
    return (text === '' ? {} : JSON.parse(text)) as T;
  }
}

function e(s: string): string {
  return encodeURIComponent(s);
}
