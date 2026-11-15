// 原件只读与对话全文检索。由 server.ts 完成口令验证后调用；不读取思考、工具结果或记忆。
import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { SessionSummary } from '../../shared/protocol.ts';
import type {
  MaterialOriginalFile,
  MaterialOriginalsResponse,
  WorkspaceExcerptResponse,
  WorkspaceLocation,
  WorkspaceMessage,
  WorkspaceSearchHit,
  WorkspaceSearchResponse,
} from '../../shared/protocol-workspace.ts';
import type { NumberedRecord } from '../../shared/records.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import { isNotFound } from '../log/session-log.ts';
import type { SidebarStore } from '../sidebar.ts';
import { BadRequestError, type Studium } from '../studium.ts';
import { currentPageText, normalizePageText } from '../page/search-text.ts';

interface WorkspaceDeps {
  hub: Hub;
  studium: Studium;
  store: SidebarStore;
}

const MAX_ORIGINAL_FILES = 3000;
const MAX_SEARCH_HITS = 60;

export async function workspaceRoute(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  method: string,
  deps: WorkspaceDeps,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (parts[1] === 'workspace' && parts.length === 3 && method === 'GET') {
    if (parts[2] === 'search') {
      send(res, await searchWorkspace(url.searchParams, deps));
      return true;
    }
    if (parts[2] === 'excerpt') {
      send(res, await workspaceExcerpt(url.searchParams, deps));
      return true;
    }
  }
  const inProject = parts[1] === 'projects' && parts[3] === 'materials' && parts.length === 6;
  const global = parts[1] === 'materials' && parts.length === 4;
  if ((!inProject && !global) || (method !== 'GET' && method !== 'HEAD')) {
    return false;
  }
  const rawMaterial = parts[inProject ? 4 : 2];
  const action = parts[inProject ? 5 : 3];
  if (rawMaterial === undefined || (action !== 'originals' && action !== 'original')) return false;
  const projectId = inProject && parts[2] !== undefined ? decode(parts[2]) : undefined;
  const material = decode(rawMaterial);
  // 全局资料搜索与原件浏览面向同一位已登录学习者；项目接口仍保留原来的归属限制。
  const { source, directory } =
    projectId !== undefined
      ? await deps.studium.originalMaterial(projectId, material)
      : await deps.studium.originalMaterialAny(material);
  const root = await originalRoot(directory);
  if (action === 'originals') {
    if (method !== 'GET') return false;
    const result = root === undefined ? { files: [], truncated: false } : await originalFiles(root);
    const listing: Omit<MaterialOriginalsResponse, 'projectId'> = {
      material,
      title: source.title,
      origin: source.origin,
      version: source.version,
      fetchedAt: source.fetchedAt,
      owner: source.owner,
      status: source.status,
      ...result,
    };
    send(res, projectId !== undefined ? { projectId, ...listing } : listing);
    return true;
  }
  if (root === undefined) throw new NotFoundError('这份资料的原件还没有准备好。');
  await serveOriginal(req, res, root, url.searchParams);
  return true;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new BadRequestError('地址编码不正确。');
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function originalRoot(directory: string): Promise<string | undefined> {
  try {
    const [root, parent] = await Promise.all([realpath(directory), realpath(dirname(directory))]);
    if (root === parent || !inside(parent, root)) throw new NotFoundError('原件目录不可读取。');
    return root;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function originalFiles(
  root: string,
): Promise<{ files: MaterialOriginalFile[]; truncated: boolean }> {
  const files: MaterialOriginalFile[] = [];
  let truncated = false;
  const walk = async (directory: string): Promise<void> => {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      // 原件只列真实文件/目录，不沿导入文件夹中的符号链接读到其他资料。
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const path = await realpath(join(directory, entry.name));
      if (!inside(root, path)) continue;
      if (entry.isDirectory()) {
        if (entry.name !== '.git') await walk(path);
      } else {
        if (files.length >= MAX_ORIGINAL_FILES) {
          truncated = true;
          return;
        }
        const info = await stat(path);
        files.push({
          file: relative(root, path).split(sep).join('/'),
          bytes: info.size,
          ...fileType(path),
        });
      }
      if (truncated) return;
    }
  };
  await walk(root);
  return { files, truncated };
}

function fileType(file: string): Pick<MaterialOriginalFile, 'mediaType' | 'preview'> {
  const extension = extname(file).toLowerCase();
  if (extension === '.pdf') return { mediaType: 'application/pdf', preview: 'pdf' };
  const images: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
  };
  if (images[extension] !== undefined) return { mediaType: images[extension], preview: 'image' };
  // HTML / SVG 和代码都按纯文字返回，防止在应用源下执行上传的内容。
  if (
    /\.(?:md|mdx|txt|text|csv|tsv|json|jsonl|xml|html?|svg|css|[cm]?js|jsx|ts|tsx|py|c|h|cpp|hpp|rs|go|java|sh|bash|sql|yaml|yml|toml|ini|cfg|log|srt|vtt|tex)$/i.test(
      file,
    ) ||
    /^(?:readme|license|makefile|dockerfile)$/i.test(basename(file))
  ) {
    return { mediaType: 'text/plain; charset=utf-8', preview: 'text' };
  }
  return { mediaType: 'application/octet-stream', preview: 'download' };
}

async function serveOriginal(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
  params: URLSearchParams,
): Promise<void> {
  const file = params.get('file') ?? '';
  if (
    file === '' ||
    file.includes('\0') ||
    file.includes('\\') ||
    isAbsolute(file) ||
    file.split('/').some((part) => part === '..' || part === '' || part === '.')
  ) {
    throw new BadRequestError('原件路径不正确。');
  }
  let path: string;
  try {
    path = await realpath(join(root, file));
  } catch (error) {
    if (isNotFound(error)) throw new NotFoundError('原件中没有这个文件。');
    throw error;
  }
  if (!inside(root, path)) throw new NotFoundError('原件中没有这个文件。');
  const info = await stat(path);
  if (!info.isFile()) throw new NotFoundError('原件中没有这个文件。');
  const type = fileType(file);
  const download = params.get('download') === '1' || type.preview === 'download';
  const name = encodeURIComponent(basename(file)).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  res.setHeader('content-type', type.mediaType);
  res.setHeader(
    'content-disposition',
    `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`,
  );
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-security-policy', "sandbox; default-src 'none'; frame-ancestors 'self'");
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('accept-ranges', 'bytes');
  const range = byteRange(req.headers.range, info.size);
  if (range === null) {
    res.writeHead(416, { 'content-range': `bytes */${info.size}` });
    res.end();
    return;
  }
  if (range !== undefined) {
    res.writeHead(206, {
      'content-range': `bytes ${range.start}-${range.end}/${info.size}`,
      'content-length': range.end - range.start + 1,
    });
  } else {
    res.writeHead(200, { 'content-length': info.size });
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  try {
    await pipeline(createReadStream(path, range ?? {}), res);
  } catch (error) {
    // 浏览器切换原件或 PDF 阅读器取消某段请求会主动断开，不把正常离开记成服务错误。
    if ((error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE') return;
    throw error;
  }
}

function byteRange(
  value: string | undefined,
  bytes: number,
): { start: number; end: number } | null | undefined {
  if (value === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (match === null || (match[1] === '' && match[2] === '') || bytes === 0) return null;
  const start = match[1] === '' ? Math.max(0, bytes - Number(match[2])) : Number(match[1]);
  const end =
    match[1] === '' || match[2] === '' ? bytes - 1 : Math.min(bytes - 1, Number(match[2]));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= bytes) {
    return null;
  }
  return { start, end };
}

/** 与现行发话视图一致：编辑替换原话，学习者重发后撤掉旧回答。 */
function visibleMessages(records: NumberedRecord[]): WorkspaceMessage[] {
  const edits = new Map<number, string>();
  const hidden: { from: number; to: number }[] = [];
  for (const { line, record } of records) {
    if (record.type !== 'message_edited') continue;
    edits.set(record.line, record.text);
    if (record.by === 'learner') hidden.push({ from: record.line, to: line });
  }
  const out: WorkspaceMessage[] = [];
  for (const { line, record } of records) {
    if (hidden.some((range) => line > range.from && line < range.to)) continue;
    const user =
      record.type === 'user_message' ||
      (record.type === 'component_action' && record.awaited && record.state !== true);
    if (!user && record.type !== 'assistant_message') continue;
    if (!('text' in record)) continue;
    const text = edits.get(line) ?? record.text;
    if (text.trim() === '') continue;
    out.push({
      line,
      at: record.at,
      role: user ? 'user' : 'assistant',
      text,
      ...(edits.has(line) ? { edited: true } : {}),
    });
  }
  return out;
}

async function visibleSessions(deps: WorkspaceDeps): Promise<WorkspaceLocation[]> {
  const sidebar = deps.store.view();
  const hidden = new Set(sidebar.hidden.map((ref) => ref.id));
  const projects = new Map(
    (await deps.studium.listProjects())
      .filter((project) => !hidden.has(project.mainSessionId))
      .map((project) => [project.mainSessionId, project.title]),
  );
  const sessions = deps.hub.listSessions();
  const all = new Map(sessions.map((session) => [session.sessionId, session]));
  const projectOf = (session: SessionSummary): string | undefined => {
    let current: SessionSummary | undefined = session;
    const seen = new Set<string>();
    while (current !== undefined && !seen.has(current.sessionId)) {
      if (hidden.has(current.sessionId) || deps.hub.isDeleted(current.sessionId)) return undefined;
      if (current.kind === 'main') return current.sessionId;
      seen.add(current.sessionId);
      current = current.parent === undefined ? undefined : all.get(current.parent);
    }
    return undefined;
  };
  return sessions.flatMap((session) => {
    if (session.kind !== 'main' && session.kind !== 'loop') return [];
    const projectId = projectOf(session);
    const projectTitle = projectId === undefined ? undefined : projects.get(projectId);
    if (projectId === undefined || projectTitle === undefined) return [];
    return [
      {
        projectId,
        projectTitle,
        sessionId: session.sessionId,
        sessionTitle:
          session.kind === 'main'
            ? projectTitle
            : (sidebar.titles[session.sessionId] ?? session.title),
      },
    ];
  });
}

function snippet(text: string, query = '', limit = 240): string {
  const found = query === '' ? 0 : text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start = Math.max(0, found - 70);
  const end = Math.min(text.length, start + Math.max(limit, query.length));
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

async function searchWorkspace(
  params: URLSearchParams,
  deps: WorkspaceDeps,
): Promise<WorkspaceSearchResponse> {
  const query = (params.get('q') ?? '').trim();
  if (query.length > 300) throw new BadRequestError('检索词最多 300 个字。');
  const source = params.get('source') ?? 'messages';
  if (source !== 'page' && source !== 'messages') throw new BadRequestError('检索范围不正确。');
  if (query === '') return { query, source, hits: [], total: 0 };
  const project = params.get('project');
  const locations = (await visibleSessions(deps)).filter(
    (location) => project === null || location.projectId === project,
  );
  const needle = (source === 'page' ? normalizePageText(query) : query).toLocaleLowerCase();
  const hits: WorkspaceSearchHit[] = [];
  let total = 0;
  const keep = (hit: WorkspaceSearchHit) => {
    total++;
    hits.push(hit);
    hits.sort((a, b) => b.at.localeCompare(a.at) || b.line - a.line);
    if (hits.length > MAX_SEARCH_HITS) hits.length = MAX_SEARCH_HITS;
  };
  for (const location of locations) {
    const records = await deps.hub.records(location.sessionId);
    if (source === 'page') {
      for (const page of await currentPageText(
        deps.studium.screenStore,
        location.sessionId,
        records,
      )) {
        if (!page.text.toLocaleLowerCase().includes(needle)) continue;
        keep({
          ...location,
          kind: 'page',
          line: page.line,
          at: page.at,
          snippet: snippet(page.text, needle),
          target: { path: page.path, text: normalizePageText(query) },
        });
      }
      continue;
    }
    const messages = visibleMessages(records);
    for (const [index, message] of messages.entries()) {
      if (!message.text.toLocaleLowerCase().includes(needle)) continue;
      keep({
        ...location,
        kind: 'message',
        line: message.line,
        at: message.at,
        role: message.role,
        snippet: snippet(message.text, query),
        context: messages.slice(Math.max(0, index - 1), index + 2).map((item) => ({
          ...item,
          text: snippet(item.text, item.line === message.line ? query : ''),
        })),
      });
    }
  }
  return { query, source, hits, total };
}

async function workspaceExcerpt(
  params: URLSearchParams,
  deps: WorkspaceDeps,
): Promise<WorkspaceExcerptResponse> {
  const session = params.get('session') ?? '';
  const line = Number(params.get('line'));
  if (!Number.isSafeInteger(line) || line < 1) throw new BadRequestError('原文位置不正确。');
  const location = (await visibleSessions(deps)).find((item) => item.sessionId === session);
  if (location === undefined) throw new NotFoundError('找不到这段对话。');
  const messages = visibleMessages(await deps.hub.records(session));
  const index = messages.findIndex((message) => message.line === line);
  if (index === -1) throw new NotFoundError('这条发话不存在，或已经撤回。');
  return { ...location, line, messages: messages.slice(Math.max(0, index - 2), index + 3) };
}

function send(res: ServerResponse, body: object): void {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
