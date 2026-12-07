// 本地服务：HTTP 收命令、SSE 推事件；只绑本机地址，每个请求都要带口令。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type {
  AddEngineeringDirRequest,
  AddMaterialRequest,
  AssignThreadRequest,
  CreateThreadRequest,
  CreateThreadResponse,
  ErrorResponse,
  ListProjectsResponse,
  ListSessionsResponse,
  MaterialListResponse,
  MineruTokenBody,
  ProjectHomeResponse,
  ProjectInstructionsRequest,
  ProjectInstructionsResponse,
  ProjectMaterialsRequest,
  ProjectMaterialsResponse,
  ProjectResponse,
  RecordsResponse,
  RerouteRequest,
  ResolveCitationsResponse,
  SectionResponse,
  SetMaterialOwnerRequest,
  SourceSearchResponse,
  TocResponse,
  UploadsResponse,
} from '../../shared/protocol.ts';
import type { EngineeringLogOrigin, LineagePointer, MessageQuote } from '../../shared/records.ts';
import type { QuotaResponse, UsageResponse } from '../../shared/usage.ts';
import { MessageImageError } from '../message-images.ts';
import { MAX_UPLOAD_BYTES } from '../uploads.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import type { Sources } from '../sources.ts';
import { BadRequestError, ConflictError, type Studium } from '../studium.ts';
import { workspaceRoute } from './workspace-routes.ts';
import { modelRoute } from './model-routes.ts';
import type { ModelSettings } from '../model/settings.ts';
import { driveRoute } from './drive-routes.ts';
import { endBody, etagOf } from './compress.ts';
import { sidebarRoute } from './sidebar-routes.ts';
import type { SidebarStore } from '../sidebar.ts';

export interface ServerOptions {
  models?: ModelSettings;
  hub: Hub;
  studium: Studium;
  sources: Sources;
  sidebar: SidebarStore;
  token: string;
  host?: string;
  publicHosts?: string[];
  port: number;
  uiDir?: string;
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
    res.setHeader('referrer-policy', 'no-referrer');
    if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/snapshots/')) {
      res.setHeader('cache-control', 'no-store');
    }
    if (!hostAllowed(req.headers.host, actualPort(), publicHosts)) {
      send(res, 403, { error: 'Host 不在允许的地址中' });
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
    const parts = url.pathname.split('/').filter(Boolean);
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
      ) {
        send(res, 400, { error: err.message });
      } else throw err;
    }
  }

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    parts: string[],
    method: string,
  ): Promise<void> {
    const { hub, studium, sources } = opts;
    if (await workspaceRoute(req, res, parts, method, { hub, studium, store: opts.sidebar })) {
      return;
    }
    if (await modelRoute(req, res, parts, method, hub, opts.models)) return;
    if (parts[1] === 'sources' && (await sourcesRoute(req, res, parts, method, sources, studium))) {
      return;
    }
    if (await sidebarRoute(req, res, parts, method, { store: opts.sidebar, hub, studium })) return;
    if (await driveRoute(req, res, parts, method, hub, studium)) return;

    // 1. 按轮固化的沙盒定量图快照（内容寻址 SHA-256，不可变）
    if (
      method === 'GET' &&
      parts[1] === 'snapshots' &&
      parts.length === 3 &&
      parts[2] !== undefined
    ) {
      const { mimeType, data } = await hub.readSnapshot(decodeURIComponent(parts[2]));
      res.writeHead(200, {
        'content-type': mimeType,
        'content-length': data.length,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      });
      res.end(data);
      return;
    }

    // 2. 全局个人说明
    if (parts[1] === 'global-instructions' && parts.length === 2) {
      if (method === 'GET') {
        send(res, 200, studium.globalInstructions() satisfies ProjectInstructionsResponse);
        return;
      }
      if (method === 'PUT') {
        const b = (await readJson(req)) as Partial<ProjectInstructionsRequest>;
        if (typeof b.text !== 'string') throw new BadRequest('text 要是字符串');
        if (
          b.expectedLine !== undefined &&
          (!Number.isInteger(b.expectedLine) || b.expectedLine < 0)
        ) {
          throw new BadRequest('expectedLine 要是非负整数');
        }
        send(
          res,
          200,
          (await studium.setGlobalInstructions(
            b.text,
            b.expectedLine,
          )) satisfies ProjectInstructionsResponse,
        );
        return;
      }
    }

    // 3. 100% 确定性创建新学习讨论串（平级直开 / 随手快问 / 拆新串 / 热分叉 / 工程日志开串）
    if (parts[1] === 'threads' && parts.length === 2 && method === 'POST') {
      const body = parseCreateThreadRequest(await readJson(req));
      send(res, 201, (await studium.createThread(body)) satisfies CreateThreadResponse);
      return;
    }

    if (method === 'GET' && parts[1] === 'quota' && parts.length === 2) {
      send(res, 200, (await opts.hub.quota()) satisfies QuotaResponse);
      return;
    }

    if (parts[1] === 'settings' && parts[2] === 'mineru-token' && parts.length === 3) {
      if (method === 'PUT') {
        const body = ((await readJson(req)) ?? {}) as Record<string, unknown>;
        if (typeof body.token !== 'string') throw new BadRequest('token 要是字符串');
        await studium.setMineruToken(body.token.slice(0, 4096));
      } else if (method !== 'GET') {
        send(res, 404, { error: '没有这个接口' });
        return;
      }
      send(res, 200, { set: await studium.mineruTokenSet() } satisfies MineruTokenBody);
      return;
    }

    // 4. 项目相关接口
    if (
      parts[1] === 'projects' &&
      parts.length === 6 &&
      parts[2] !== undefined &&
      parts[3] === 'materials' &&
      parts[4] !== undefined &&
      parts[5] === 'owner' &&
      method === 'POST'
    ) {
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
      const mainId = parts[2];
      const what = `${parts[3] ?? ''}/${parts[4] ?? ''}`;
      if (method === 'DELETE' && parts[3] === 'engineering-dirs' && parts[4] !== undefined) {
        send(res, 200, {
          dirs: await studium.removeEngineeringDir(mainId, decodeURIComponent(parts[4])),
        });
        return;
      }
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
      if (parts[3] === 'home' && method === 'GET') {
        send(res, 200, (await studium.projectHome(mainId)) satisfies ProjectHomeResponse);
        return;
      }
      if (parts[3] === 'engineering-dirs' && method === 'GET') {
        send(res, 200, { dirs: await studium.engineeringDirs(mainId) });
        return;
      }
      if (parts[3] === 'engineering-dirs' && method === 'POST') {
        const b = (await readJson(req)) as Partial<AddEngineeringDirRequest>;
        send(res, 201, { dirs: await studium.addEngineeringDir(mainId, b) });
        return;
      }
      if (parts[3] === 'uploads' && method === 'GET') {
        send(res, 200, { items: await studium.uploadsOf(mainId) } satisfies UploadsResponse);
        return;
      }
      if (parts[3] === 'usage' && method === 'GET') {
        send(res, 200, (await hub.usage(mainId)) satisfies UsageResponse);
        return;
      }
      if (parts[3] === 'uploads' && method === 'POST') {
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
        ) {
          throw new BadRequest('expectedLine 要是非负整数');
        }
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
        const fromRaw = new URL(req.url ?? '/', 'http://localhost').searchParams.get('from');
        const from = fromRaw === null || fromRaw === '' ? 1 : Number(fromRaw);
        if (!Number.isInteger(from) || from < 1) throw new BadRequest('from 要是正整数');
        send(res, 200, (await studium.recordsView(id, from)) satisfies RecordsResponse);
        return;
      }
      if (method === 'POST') {
        const body = ((await readJson(req)) ?? {}) as {
          text?: unknown;
          quotes?: unknown;
          images?: unknown;
          projectId?: unknown;
          line?: unknown;
        };
        switch (action) {
          case 'messages': {
            if (
              body.images !== undefined &&
              !(
                Array.isArray(body.images) &&
                body.images.every((x: unknown) => typeof x === 'string')
              )
            ) {
              throw new BadRequest('images 要是图片标识数组');
            }
            const images = body.images ?? [];
            if (images.length > 4) throw new BadRequest('一次最多发送4张图片');
            if (typeof body.text !== 'string' || (body.text.trim() === '' && images.length === 0)) {
              throw new BadRequest('写点内容或选择图片再发送');
            }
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
          case 'assign': {
            const reqBody = body as Partial<AssignThreadRequest>;
            if (typeof reqBody.projectId !== 'string' || reqBody.projectId.trim() === '') {
              throw new BadRequest('projectId 要是非空字符串');
            }
            const session = await studium.assignThread(id, reqBody.projectId.trim());
            send(res, 200, { session });
            return;
          }
          case 'undo-instructions': {
            if (typeof body.line !== 'number' || !Number.isInteger(body.line) || body.line < 1) {
              throw new BadRequest('line 要是正整数');
            }
            send(res, 200, await studium.undoInstructions(id, body.line));
            return;
          }
          case 'stop':
            await studium.stopTurn(id);
            send(res, 202, {});
            return;
          case 'edit': {
            if (typeof body.text !== 'string') throw new BadRequest('text 要是字符串');
            await studium.editLast(id, body.text);
            send(res, 202, {});
            return;
          }
          case 'delete':
            await studium.deleteThread(id);
            send(res, 200, {});
            return;
        }
      }
    }
    send(res, 404, { error: '没有这个接口' });
  }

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

  function openSse(res: ServerResponse): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(': ok\n\n');
    sseClients.add(res);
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
    let body: Buffer;
    let html = false;
    try {
      body = await readFile(file);
    } catch {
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
  endBody(res, status, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify(body));
}

function hostAllowed(
  host: string | undefined,
  port: number,
  publicHosts: ReadonlySet<string>,
): boolean {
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

async function readUpload(
  req: IncomingMessage,
  limit = MAX_UPLOAD_BYTES,
): Promise<{ path: string; data: Buffer }[]> {
  const type = req.headers['content-type'] ?? '';
  if (!type.startsWith('multipart/form-data')) {
    throw new BadRequest('要用 multipart/form-data 传文件');
  }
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

function parseLineagePointer(raw: unknown, field: string): LineagePointer | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null) throw new BadRequest(`${field} 要是对象`);
  const p = raw as { sessionId?: unknown; line?: unknown; excerpt?: unknown };
  if (typeof p.sessionId !== 'string' || p.sessionId.trim() === '') {
    throw new BadRequest(`${field}.sessionId 要是非空字符串`);
  }
  if (typeof p.line !== 'number' || !Number.isInteger(p.line) || p.line < 1) {
    throw new BadRequest(`${field}.line 要是正整数`);
  }
  return {
    sessionId: p.sessionId.trim(),
    line: p.line,
    ...(typeof p.excerpt === 'string' && p.excerpt.trim() !== ''
      ? { excerpt: p.excerpt.trim() }
      : {}),
  };
}

function parseEngLogOrigin(raw: unknown): EngineeringLogOrigin | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null) throw new BadRequest('engLogOrigin 要是对象');
  const e = raw as { dirId?: unknown; dirName?: unknown; line?: unknown };
  if (typeof e.dirId !== 'string' || e.dirId.trim() === '') {
    throw new BadRequest('engLogOrigin.dirId 要是非空字符串');
  }
  if (typeof e.line !== 'number' || !Number.isInteger(e.line) || e.line < 1) {
    throw new BadRequest('engLogOrigin.line 要是正整数');
  }
  return {
    dirId: e.dirId.trim(),
    dirName: typeof e.dirName === 'string' ? e.dirName.trim() : '',
    line: e.line,
  };
}

function parseCreateThreadRequest(raw: unknown): CreateThreadRequest {
  const b = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (b.projectId !== undefined && typeof b.projectId !== 'string') {
    throw new BadRequest('projectId 要是字符串');
  }
  if (b.title !== undefined && typeof b.title !== 'string') {
    throw new BadRequest('title 要是字符串');
  }
  if (b.text !== undefined && typeof b.text !== 'string') {
    throw new BadRequest('text 要是字符串');
  }
  if (
    b.images !== undefined &&
    !(Array.isArray(b.images) && b.images.every((x) => typeof x === 'string'))
  ) {
    throw new BadRequest('images 要是字符串数组');
  }
  const quotes = Array.isArray(b.quotes)
    ? b.quotes
        .slice(0, 20)
        .map(parseQuote)
        .filter((q): q is MessageQuote => q !== undefined)
    : undefined;
  const spawnedFrom = parseLineagePointer(b.spawnedFrom, 'spawnedFrom');
  const forkedFrom = parseLineagePointer(b.forkedFrom, 'forkedFrom');
  const engLogOrigin = parseEngLogOrigin(b.engLogOrigin);
  return {
    ...(typeof b.projectId === 'string' && b.projectId.trim() !== ''
      ? { projectId: b.projectId.trim() }
      : {}),
    ...(typeof b.title === 'string' && b.title.trim() !== '' ? { title: b.title.trim() } : {}),
    ...(typeof b.text === 'string' ? { text: b.text } : {}),
    ...(quotes !== undefined && quotes.length > 0 ? { quotes } : {}),
    ...(Array.isArray(b.images) && b.images.length > 0 ? { images: b.images } : {}),
    ...(spawnedFrom !== undefined ? { spawnedFrom } : {}),
    ...(forkedFrom !== undefined ? { forkedFrom } : {}),
    ...(engLogOrigin !== undefined ? { engLogOrigin } : {}),
  };
}

function parseQuote(raw: unknown): MessageQuote | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const q = raw as {
    line?: unknown;
    text?: unknown;
    before?: unknown;
    after?: unknown;
    block?: unknown;
  };
  const text =
    typeof q.text === 'string' && q.text.trim() !== '' ? q.text.slice(0, 4000) : undefined;
  if (text === undefined) return undefined;
  return {
    ...(typeof q.line === 'number' && Number.isInteger(q.line) ? { line: q.line } : {}),
    ...(typeof q.block === 'string' && q.block.trim() !== '' && q.block.length <= 200
      ? { block: q.block.trim() }
      : {}),
    text,
    ...(typeof q.before === 'string' && q.before !== '' ? { before: q.before.slice(-40) } : {}),
    ...(typeof q.after === 'string' && q.after !== '' ? { after: q.after.slice(0, 40) } : {}),
  };
}
