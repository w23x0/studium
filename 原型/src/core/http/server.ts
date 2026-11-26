// 本地服务：HTTP 收命令、SSE 推事件；只绑本机地址，每个请求都要带口令。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import type {
  ErrorResponse,
  ListProjectsResponse,
  ProjectResponse,
  ProjectMaterialsRequest,
  AddMaterialRequest,
  ProjectMaterialsResponse,
  ListSessionsResponse,
  RecordsResponse,
  MaterialListResponse,
  SourceSearchResponse,
  ResolveCitationsResponse,
  SectionResponse,
  TocResponse,
  SetMaterialOwnerRequest,
  ProjectInstructionsRequest,
  ProjectInstructionsResponse,
  RerouteRequest,
  UploadsResponse,
} from '../../shared/protocol.ts';
import type { MessageQuote } from '../../shared/records.ts';
import { checkPagePath } from '../../shared/page-env.ts';
import type { QuotaResponse, UsageResponse } from '../../shared/usage.ts';
import { MessageImageError } from '../message-images.ts';
import { MAX_UPLOAD_BYTES } from '../uploads.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import type { Sources } from '../sources.ts';
import { BadRequestError, ConflictError, type Studium } from '../studium.ts';
import { workspaceRoute } from './workspace-routes.ts';
import { modelRoute } from './model-routes.ts';
import type { ModelSettings } from '../model/settings.ts';
import { pageBase, pageFileRoute } from './page-routes.ts';
import { driveRoute } from './drive-routes.ts';
import { screenRoute } from './screen-routes.ts';
import { endBody, etagOf } from './compress.ts';
import { sidebarRoute } from './sidebar-routes.ts';
import type { SidebarStore } from '../sidebar.ts';

export interface ServerOptions {
  models?: ModelSettings;
  hub: Hub;
  studium: Studium;
  /** 原文与出处（批 2a）：资料浏览、检索、资料出处。 */
  sources: Sources;
  /** 左栏的界面操作（置顶、从列表删掉、对话改名）。 */
  sidebar: SidebarStore;
  token: string;
  host?: string;
  /** 明确允许的公网域名；服务仍只监听本机，由反向代理转入。 */
  publicHosts?: string[];
  port: number;
  /** 构建好的界面目录；不给就只提供 API。 */
  uiDir?: string;
  /** 标准学习环境的底座包（runtime.js）所在目录（W23）。 */
  pageRuntimeDir?: string;
}

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MAX_BODY = 1 << 20;

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  const publicHosts = new Set(
    (opts.publicHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean),
  );
  const sseClients = new Set<ServerResponse>();
  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: '核心内部错误，详见核心日志' });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // 访问口令与学习页钥可能在 URL 中，不随后续资源或跳转的 Referer 传出。
    res.setHeader('referrer-policy', 'no-referrer');
    if (url.pathname.startsWith('/api/')) res.setHeader('cache-control', 'no-store');
    if (!hostAllowed(req.headers.host, actualPort(), publicHosts)) {
      send(res, 403, { error: 'Host 不在允许的地址中' });
      return;
    }
    // 标准学习环境的页面文件（W23）：不要口令，要地址里的钥
    if (await pageFileRoute(req, res, url.pathname, opts)) return;
    if (url.pathname.startsWith(`${PAGE_LIB}/`)) {
      await servePageLib(res, url.pathname.slice(PAGE_LIB.length + 1));
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      await serveStatic(res, url.pathname);
      return;
    }
    if (!authorized(req, url, opts.token)) {
      send(res, 401, { error: '口令不对，请重新登录' });
      return;
    }
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    const method = req.method ?? 'GET';

    if (method === 'GET' && url.pathname === '/api/auth') {
      send(res, 200, { authenticated: true });
      return;
    }

    if (method === 'GET' && parts[1] === 'events' && parts.length === 2) {
      openSse(res);
      return;
    }
    try {
      await route(req, res, parts, method);
    } catch (err) {
      if (err instanceof ConflictError) send(res, 409, { error: err.message });
      else if (err instanceof NotFoundError) send(res, 404, { error: err.message });
      else if (
        err instanceof BadRequest ||
        err instanceof BadRequestError ||
        err instanceof MessageImageError
      )
        send(res, 400, { error: err.message });
      else throw err;
    }
  }

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    parts: string[],
    method: string,
  ): Promise<void> {
    const { hub, studium, sources } = opts;
    if (await workspaceRoute(req, res, parts, method, { hub, studium, store: opts.sidebar }))
      return;
    if (await modelRoute(req, res, parts, method, hub, opts.models)) return;
    if (parts[1] === 'sources' && (await sourcesRoute(req, res, parts, method, sources, studium)))
      return;
    if (await sidebarRoute(req, res, parts, method, { store: opts.sidebar, hub, studium })) return;
    if (await screenRoute(req, res, parts, method, studium)) return;
    if (await driveRoute(req, res, parts, method, hub, studium)) return;
    // 标准学习环境的页面地址前缀（W23）：界面拿去开小窗
    if (
      method === 'GET' &&
      parts[1] === 'sessions' &&
      parts[2] !== undefined &&
      parts[3] === 'page' &&
      parts.length === 4
    ) {
      await hub.opened(parts[2]);
      send(res, 200, { base: pageBase(opts.token, parts[2]) });
      return;
    }
    if (method === 'GET' && (await readRoute(res, parts))) return;
    if (
      parts[1] === 'projects' &&
      parts.length === 6 &&
      parts[2] !== undefined &&
      parts[3] === 'materials' &&
      parts[4] !== undefined &&
      parts[5] === 'owner' &&
      method === 'POST'
    ) {
      // 改一份资料归谁（W11 §2）：{ owner: 'learner' | 'project', projects? }
      const b = (await readJson(req)) as Partial<SetMaterialOwnerRequest>;
      if (b.owner !== 'learner' && b.owner !== 'project') {
        throw new BadRequest('owner 要是 learner 或 project');
      }
      if (
        b.projects !== undefined &&
        !(Array.isArray(b.projects) && b.projects.every((x) => typeof x === 'string'))
      ) {
        throw new BadRequest('projects 要是字符串数组');
      }
      await studium.setMaterialOwner(
        parts[2],
        decodeURIComponent(parts[4]),
        b.owner,
        b.projects,
        'learner',
      );
      send(res, 200, { items: await studium.uploadsOf(parts[2]) } satisfies UploadsResponse);
      return;
    }
    if (
      method === 'POST' &&
      parts[1] === 'projects' &&
      parts.length === 6 &&
      parts[2] !== undefined &&
      parts[3] === 'materials' &&
      parts[4] !== undefined &&
      parts[5] === 'classification'
    ) {
      const b = (await readJson(req)) as { to?: unknown };
      if (b.to !== '资料' && b.to !== '学过的') throw new BadRequest('to 要是 资料 或 学过的');
      send(res, 200, await studium.classifyMaterial(parts[2], decodeURIComponent(parts[4]), b.to));
      return;
    }
    if (parts[1] === 'projects' && parts.length === 5 && parts[2] !== undefined) {
      // 工单 W9：重试、改判、删导入
      const mainId = parts[2];
      const what = `${parts[3] ?? ''}/${parts[4] ?? ''}`;
      if (method === 'POST' && what === 'materials/retry') {
        const b = (await readJson(req)) as { material?: unknown };
        if (typeof b.material !== 'string') throw new BadRequest('material 要是字符串');
        send(res, 200, await studium.retryMaterial(mainId, b.material));
        return;
      }
      if (method === 'POST' && what === 'uploads/reroute') {
        const b = (await readJson(req)) as Partial<RerouteRequest>;
        if (typeof b.upload !== 'string' || typeof b.file !== 'string') {
          throw new BadRequest('upload 与 file 要是字符串');
        }
        if (b.to !== '资料' && b.to !== '学过的') throw new BadRequest('to 要是 资料 或 学过的');
        await studium.reroute(mainId, b.upload, b.file, b.to);
        send(res, 200, { items: await studium.uploadsOf(mainId) } satisfies UploadsResponse);
        return;
      }
    }
    if (parts[1] === 'projects' && parts.length === 4 && parts[2] !== undefined) {
      const mainId = parts[2];
      if (parts[3] === 'uploads' && method === 'GET') {
        send(res, 200, { items: await studium.uploadsOf(mainId) } satisfies UploadsResponse);
        return;
      }
      if (parts[3] === 'usage' && method === 'GET') {
        send(res, 200, (await hub.usage(mainId)) satisfies UsageResponse);
        return;
      }
      if (parts[3] === 'uploads' && method === 'POST') {
        // multipart：files 一个或多个；paths（可选）= 同序的相对路径 JSON 数组（文件夹按相对路径传）
        const files = await readUpload(req);
        send(res, 201, { items: await studium.upload(mainId, files) } satisfies UploadsResponse);
        return;
      }
      if (parts[3] === 'instructions' && method === 'GET') {
        send(res, 200, (await studium.instructions(mainId)) satisfies ProjectInstructionsResponse);
        return;
      }
      if (parts[3] === 'instructions' && method === 'PUT') {
        const b = (await readJson(req)) as Partial<ProjectInstructionsRequest>;
        if (typeof b.text !== 'string') throw new BadRequest('text 要是字符串');
        if (
          b.expectedLine !== undefined &&
          (!Number.isInteger(b.expectedLine) || b.expectedLine < 0)
        )
          throw new BadRequest('expectedLine 要是非负整数');
        send(
          res,
          200,
          (await studium.setInstructions(
            mainId,
            b.text,
            'learner',
            undefined,
            b.expectedLine,
          )) satisfies ProjectInstructionsResponse,
        );
        return;
      }
      if (parts[3] === 'materials' && method === 'GET') {
        send(res, 200, (await studium.materials(mainId)) satisfies ProjectMaterialsResponse);
        return;
      }
      if (parts[3] === 'materials' && method === 'POST') {
        const body = (await readJson(req)) as Partial<ProjectMaterialsRequest> &
          Partial<AddMaterialRequest>;
        // 加一份资料（工单 W8 §4.2）：{ kind, origin, title?, commit? }，后台处理，状态随处理更新
        if (body.kind !== undefined) {
          send(
            res,
            200,
            (await studium.addMaterial(mainId, body)) satisfies ProjectMaterialsResponse,
          );
          return;
        }
        const v = body.remove;
        if (v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) {
          throw new BadRequest('remove 要是字符串数组');
        }
        send(
          res,
          200,
          (await studium.changeMaterials(mainId, body)) satisfies ProjectMaterialsResponse,
        );
        return;
      }
    }
    if (parts[1] === 'projects' && parts.length === 2) {
      if (method === 'GET') {
        send(res, 200, { projects: await studium.listProjects() } satisfies ListProjectsResponse);
        return;
      }
      if (method === 'POST') {
        const body = (await readJson(req)) as { title?: unknown };
        const id = await studium.createProject(
          typeof body.title === 'string' ? body.title : undefined,
        );
        send(res, 201, { mainSessionId: id } satisfies ProjectResponse);
        return;
      }
    }
    if (parts[1] !== 'sessions') {
      send(res, 404, { error: '没有这个接口' });
      return;
    }
    const id = parts[2];
    const action = parts[3];
    if (id === undefined && method === 'GET') {
      send(res, 200, { sessions: hub.listSessions() } satisfies ListSessionsResponse);
      return;
    }
    if (id !== undefined && action === 'images') {
      if (method === 'POST' && parts.length === 4) {
        const files = await readUpload(req, 22 * 1024 * 1024);
        send(res, 201, {
          images: await hub.uploadImages(
            id,
            files.map((f) => ({ name: f.path, data: f.data })),
          ),
        });
        return;
      }
      if (method === 'GET' && parts.length === 5 && parts[4] !== undefined) {
        const { image, data } = await hub.readImage(id, decodeURIComponent(parts[4]));
        res.writeHead(200, {
          'content-type': image.mimeType,
          'content-length': data.length,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        });
        res.end(data);
        return;
      }
    }
    if (id !== undefined && parts.length === 4) {
      if (action === 'records' && method === 'GET') {
        // from（可选）：只要这一行起（含）的记录（驱动工具取一轮的增量用）
        const fromRaw = new URL(req.url ?? '/', 'http://localhost').searchParams.get('from');
        const from = fromRaw === null || fromRaw === '' ? 1 : Number(fromRaw);
        if (!Number.isInteger(from) || from < 1) throw new BadRequest('from 要是正整数');
        const records = (await hub.records(id)).filter((r) => r.line >= from);
        send(res, 200, { records, running: hub.isRunning(id) } satisfies RecordsResponse);
        return;
      }
      if (method === 'POST') {
        // 请求体是 JSON null 时当作什么都没给（各动作自己报缺什么）
        const body = ((await readJson(req)) ?? {}) as {
          text?: unknown;
          quotes?: unknown;
          images?: unknown;
        };
        switch (action) {
          case 'messages': {
            if (
              body.images !== undefined &&
              !(
                Array.isArray(body.images) &&
                body.images.every((x: unknown) => typeof x === 'string')
              )
            )
              throw new BadRequest('images 要是图片标识数组');
            const images = body.images ?? [];
            if (images.length > 4) throw new BadRequest('一次最多发送4张图片');
            if (typeof body.text !== 'string' || (body.text.trim() === '' && images.length === 0)) {
              throw new BadRequest('写点内容或选择图片再发送');
            }
            // 竖流学习页：选中页面上几处再说的（10-29 #74；11-05 #92 起可多处）
            const raw = Array.isArray(body.quotes) ? (body.quotes as unknown[]) : [];
            const quotes = raw
              .slice(0, 20)
              .map(parseQuote)
              .filter((q): q is MessageQuote => q !== undefined);
            await studium.learnerSays(
              id,
              body.text,
              quotes.length > 0 ? quotes : undefined,
              images.length > 0 ? images : undefined,
            );
            send(res, 202, {});
            return;
          }
          case 'stop':
            // 学习者在生成中途点了停止（W12 §4.4）
            await studium.stopTurn(id);
            send(res, 202, {});
            return;
          case 'edit': {
            // 停下后改自己刚发的那句、重新生成（W12 §4.4）
            if (typeof body.text !== 'string') throw new BadRequest('text 要是字符串');
            await studium.editLast(id, body.text);
            send(res, 202, {});
            return;
          }
          case 'delete':
            // 学习者删一个讨论串（W12 §4.3）：删前界面确认过一次
            await studium.deleteThread(id);
            send(res, 200, {});
            return;
          case 'end':
            // 学习者在讨论串栏“⋯”里点结束（W19，照 Claude 项目的讨论串）
            await studium.endThread(id);
            send(res, 200, {});
            return;
        }
      }
    }
    send(res, 404, { error: '没有这个接口' });
  }

  /** 原文与出处的接口（/api/sources/…）；认出路径就回答并返回真。 */
  async function sourcesRoute(
    req: IncomingMessage,
    res: ServerResponse,
    parts: string[],
    method: string,
    src: Sources,
    studium: Studium,
  ): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const q = url.searchParams;
    const what = parts.slice(2).join('/');
    const str = (name: string): string => {
      const v = q.get(name);
      if (v === null || v === '') throw new BadRequest(`缺少参数 ${name}`);
      return v;
    };
    const int = (name: string): number | undefined => {
      const v = q.get(name);
      if (v === null || v === '') return undefined;
      const n = Number(v);
      if (!Number.isInteger(n)) throw new BadRequest(`${name} 要是整数`);
      return n;
    };
    if (method === 'GET') {
      switch (what) {
        case 'materials': {
          const list = await src.materials();
          const project = q.get('project');
          if (project !== null && project !== '') {
            // 本项目能读的（按归属）标出来
            const chosen = new Set(await studium.scopeOf(project));
            list.materials = list.materials.map((b) => ({ ...b, selected: chosen.has(b.id) }));
          }
          send(res, 200, list satisfies MaterialListResponse);
          return true;
        }
        case 'toc':
          send(res, 200, (await src.toc(str('material'))) satisfies TocResponse);
          return true;
        case 'section':
          send(
            res,
            200,
            (await src.section(
              str('material'),
              str('file'),
              int('from'),
              int('to'),
            )) satisfies SectionResponse,
          );
          return true;
        case 'search': {
          // project 给了：只搜本项目能读的资料；all=1 或明确给 material 时不限项目（学习者自己浏览用）
          const project = q.get('project');
          const material = q.get('material') ?? undefined;
          const scope =
            project !== null &&
            project !== '' &&
            (material === undefined || material === '') &&
            q.get('all') !== '1'
              ? await studium.scopeOf(project)
              : undefined;
          send(
            res,
            200,
            (await src.search(
              str('q'),
              material,
              int('limit'),
              scope,
            )) satisfies SourceSearchResponse,
          );
          return true;
        }
      }
      return false;
    }
    if (method === 'POST' && what === 'citations') {
      const body = (await readJson(req)) as { text?: unknown };
      if (typeof body.text !== 'string') throw new BadRequest('text 要是字符串');
      send(res, 200, {
        citations: await src.citations(body.text),
      } satisfies ResolveCitationsResponse);
      return true;
    }
    return false;
  }

  /** 只读接口（GET）；认出路径就回答并返回真。W19 起一次学习的依据面板、学过的记录面板撤掉，只剩额度。 */
  async function readRoute(res: ServerResponse, parts: string[]): Promise<boolean> {
    if (parts[1] === 'quota' && parts.length === 2) {
      send(res, 200, (await opts.hub.quota()) satisfies QuotaResponse);
      return true;
    }
    return false;
  }

  function openSse(res: ServerResponse): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(': ok\n\n');
    sseClients.add(res);
    // 注释帧保活，不产生业务事件；避免代理把没有新消息的连接当作空闲连接切断。
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
    heartbeat.unref();
    res.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  }

  const unsubscribe = opts.hub.subscribe((e) => {
    const frame = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of sseClients) c.write(frame);
  });

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    if (opts.uiDir === undefined) {
      send(res, 404, { error: '界面未构建；运行 npm start' });
      return;
    }
    const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
    const file = join(opts.uiDir, rel);
    if (!file.startsWith(opts.uiDir)) {
      send(res, 403, { error: '路径越界' });
      return;
    }
    // 打包出来的 assets/ 文件名里带内容指纹，浏览器可以一直留着；首页每次问一下变没变（没变回 304）
    let body: Buffer;
    let html = false;
    try {
      body = await readFile(file);
    } catch {
      // 前端路由：不认识的路径都回 index.html
      body = await readFile(join(opts.uiDir, 'index.html'));
      html = true;
    }
    const type = html ? MIME['.html'] : (MIME[extname(file)] ?? 'application/octet-stream');
    const immutable = !html && rel.replace(/\\/g, '/').startsWith('/assets/');
    endBody(
      res,
      200,
      {
        'content-type': type,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
      body,
      { etag: etagOf(body) },
    );
  }

  /**
   * 组件与页面里能用的本机库（KaTeX）与标准学习环境的底座（runtime.js，W23）：页面跑在不联网、来源不透明的小窗里，
   * 只能从这里取；字体要跨来源，所以带 CORS 头。不要口令（同界面的静态文件）。
   */
  async function servePageLib(res: ServerResponse, rel: string): Promise<void> {
    const clean = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    if (clean === 'runtime.js') {
      if (opts.pageRuntimeDir === undefined) {
        send(res, 404, { error: '底座没构建；运行 npm start' });
        return;
      }
      try {
        const body = await readFile(join(opts.pageRuntimeDir, 'runtime.js'));
        // 每次问一下变没变：没变回 304，不再传整份（约 1MB）
        endBody(
          res,
          200,
          {
            'content-type': MIME['.js'],
            'access-control-allow-origin': '*',
            'cache-control': 'no-cache',
          },
          body,
          { etag: etagOf(body) },
        );
      } catch {
        send(res, 404, { error: '底座没构建；运行 npm start' });
      }
      return;
    }
    if (!clean.startsWith('katex/')) {
      send(res, 404, { error: '没有这个库' });
      return;
    }
    const file = join(KATEX_DIST, clean.slice('katex/'.length));
    if (!file.startsWith(KATEX_DIST)) {
      send(res, 403, { error: '路径越界' });
      return;
    }
    try {
      const body = await readFile(file);
      endBody(
        res,
        200,
        {
          'content-type': MIME[extname(file)] ?? 'application/octet-stream',
          'access-control-allow-origin': '*',
          'cache-control': 'max-age=86400',
        },
        body,
        { etag: etagOf(body) },
      );
    } catch {
      send(res, 404, { error: '没有这个文件' });
    }
  }

  function actualPort(): number {
    const a = server.address();
    return typeof a === 'object' && a !== null ? a.port : opts.port;
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      resolve();
    });
  });
  const port = actualPort();
  return {
    port,
    url: `http://${host}:${String(port)}`,
    close: async () => {
      unsubscribe();
      for (const c of sseClients) c.end();
      await new Promise<void>((r) => {
        server.close(() => {
          r();
        });
      });
    },
  };
}

class BadRequest extends Error {}

/** 组件能用的本机库的地址前缀（界面拼组件小窗时用同一个，见 src/ui/page-frame.ts）。 */
const PAGE_LIB = '/page-lib';
const KATEX_DIST = join(dirname(fileURLToPath(import.meta.resolve('katex/package.json'))), 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function send(res: ServerResponse, status: number, body: object | ErrorResponse): void {
  // 大的（对话记录动辄几百 KB）压缩后再送
  endBody(res, status, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify(body));
}

function hostAllowed(
  host: string | undefined,
  port: number,
  publicHosts: ReadonlySet<string>,
): boolean {
  // 挡 DNS 重绑定：本机地址、明确配置的公网域名，以及经 tailscale serve 来的 ts.net 名字。
  // （ts.net 的解析归 Tailscale 管，外人没法把它指到本机）
  if (host !== undefined && publicHosts.has(host.toLowerCase())) return true;
  if (host?.endsWith('.ts.net') === true) return true;
  return host === `127.0.0.1:${String(port)}` || host === `localhost:${String(port)}`;
}

function authorized(req: IncomingMessage, url: URL, token: string): boolean {
  const header = req.headers.authorization;
  const given = header?.startsWith('Bearer ') ? header.slice(7) : url.searchParams.get('token');
  if (given === null) return false;
  const supplied = Buffer.from(given);
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new BadRequest('请求体太大');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BadRequest('请求体不是 JSON');
  }
}

/** 读 multipart 上传：files 一个或多个；paths 是同序的相对路径（浏览器传文件夹时文件名里可能没有目录）。 */
async function readUpload(
  req: IncomingMessage,
  limit = MAX_UPLOAD_BYTES,
): Promise<{ path: string; data: Buffer }[]> {
  const type = req.headers['content-type'] ?? '';
  if (!type.startsWith('multipart/form-data'))
    throw new BadRequest('要用 multipart/form-data 传文件');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      throw new BadRequest(`一次上传最多 ${String(limit / 1024 / 1024)} MB；分几次传`);
    }
    chunks.push(chunk);
  }
  let form: FormData;
  try {
    form = await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': type },
    }).formData();
  } catch {
    throw new BadRequest('上传的内容读不出来');
  }
  const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
  const rawPaths = form.get('paths');
  let paths: unknown = [];
  if (typeof rawPaths === 'string') {
    try {
      paths = JSON.parse(rawPaths);
    } catch {
      throw new BadRequest('paths 要是 JSON 数组');
    }
  }
  return Promise.all(
    files.map(async (f, i) => {
      const p = Array.isArray(paths) && typeof paths[i] === 'string' ? paths[i] : f.name;
      return { path: p, data: Buffer.from(await f.arrayBuffer()) };
    }),
  );
}

/** 学习者选中的一处（学习页发来的）：某一行里的一段原文（带前后几个字），或一个组件；什么都没有的不算。 */
function parseQuote(raw: unknown): MessageQuote | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const q = raw as {
    line?: unknown;
    file?: unknown;
    text?: unknown;
    component?: unknown;
    before?: unknown;
    after?: unknown;
    block?: unknown;
    version?: unknown;
  };
  const text =
    typeof q.text === 'string' && q.text.trim() !== '' ? q.text.slice(0, 4000) : undefined;
  const component =
    typeof q.component === 'string' && q.component.trim() !== ''
      ? q.component.slice(0, 100)
      : undefined;
  if (text === undefined && component === undefined) return undefined;
  const file = typeof q.file === 'string' ? checkPagePath(q.file) : undefined;
  return {
    ...(typeof file === 'string' ? { file } : {}),
    ...(typeof q.block === 'string' && q.block.trim() !== '' && q.block.length <= 200
      ? { block: q.block.trim() }
      : {}),
    ...(typeof q.version === 'number' && Number.isInteger(q.version) && q.version > 0
      ? { version: q.version }
      : {}),
    ...(typeof q.line === 'number' && Number.isInteger(q.line) ? { line: q.line } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(component !== undefined ? { component } : {}),
    ...(text !== undefined && typeof q.before === 'string' && q.before !== ''
      ? { before: q.before.slice(-40) }
      : {}),
    ...(text !== undefined && typeof q.after === 'string' && q.after !== ''
      ? { after: q.after.slice(0, 40) }
      : {}),
  };
}
