// 驱动接口（见 原型/驱动.md）：agent 驱动对话、编排测试时比界面多要的三样——等全项目安静、带行号的原文、页面内容。
// 发话、停止、结束等动作用界面那套接口，这里不重复。类型在 src/shared/protocol-drive.ts。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPageLoop, pageState } from '../../shared/page-blocks.ts';
import type {
  DrivePageBlock,
  DrivePageFile,
  DrivePageResponse,
  DriveSessionState,
  DriveTranscriptResponse,
  DriveWaitResponse,
} from '../../shared/protocol-drive.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import { BadRequestError, type Studium } from '../studium.ts';
import { renderTranscript } from '../transcript.ts';

/** 一次等待最多这么久（客户端多数默认 5 分钟收不到响应头就断，要更久就分几次等）。 */
const MAX_WAIT_MS = 240_000;
/** 默认要连续安静这么久才算：一轮跑完到回话排进对方队列之间没有空档，这里防的是程序在轮外补做的事。 */
const DEFAULT_SETTLE_MS = 1500;
const POLL_MS = 200;
/** 页面文件内容每份最多给这么多字节。 */
const MAX_FILE_BYTES = 64 * 1024;

/** 认出驱动接口就回答并返回真。 */
export async function driveRoute(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  method: string,
  hub: Hub,
  studium: Studium,
): Promise<boolean> {
  if (method !== 'GET') return false;
  const url = new URL(req.url ?? '/', 'http://localhost');
  const q = url.searchParams;
  const [, a, id, b] = parts;
  if (parts.length !== 4 || id === undefined) return false;

  if (a === 'projects' && b === 'wait') {
    const project = hub.listSessions().find((s) => s.sessionId === id);
    if (project?.kind !== 'main') throw new NotFoundError(`没有这个项目：${id}`);
    // 客户端断开就不等了（对象包一层：闭包里改的值，类型检查看不出循环里会变）
    const conn = { gone: false };
    res.on('close', () => (conn.gone = true));
    const timeout = Math.min(int(q, 'timeout') ?? 60_000, MAX_WAIT_MS);
    const settle = int(q, 'settle') ?? DEFAULT_SETTLE_MS;
    const tidy = q.get('tidy') === '1';
    const t0 = Date.now();
    let quietSince: number | undefined;
    const look = () => ({
      busy: hub.busy(hub.projectSessions(id)),
      tidying: studium.tidier.busy(),
    });
    let now = look();
    for (;;) {
      const t = Date.now();
      if (now.busy.length === 0 && (!tidy || now.tidying.length === 0)) {
        quietSince ??= t;
        if (t - quietSince >= settle) break;
      } else quietSince = undefined;
      if (t - t0 >= timeout || conn.gone) break;
      await new Promise((r) => setTimeout(r, POLL_MS));
      now = look();
    }
    if (conn.gone) return true;
    const body: DriveWaitResponse = {
      idle: quietSince !== undefined && Date.now() - quietSince >= settle,
      waitedMs: Date.now() - t0,
      busy: now.busy,
      tidying: now.tidying,
      sessions: await states(hub, id),
    };
    send(res, 200, body);
    return true;
  }

  if (a !== 'sessions') return false;

  if (b === 'transcript') {
    const opened = await hub.opened(id);
    const from = int(q, 'from') ?? 1;
    const records = await hub.records(id);
    const text = renderTranscript(
      records.filter((r) => r.line >= from),
      (s) => hub.labelOf(s),
      opened.kind === 'main' ? '主对话' : '教学',
    );
    const body: DriveTranscriptResponse = { sessionId: id, from, lines: records.length, text };
    send(res, 200, body);
    return true;
  }

  if (b === 'page-content') {
    const opened = await hub.opened(id);
    if (!isPageLoop(opened.page)) throw new BadRequestError('这个对话没有块页面');
    const records = await hub.records(id);
    const atLine = int(q, 'line') ?? records.length + 1;
    const s = pageState(records, atLine);
    const read = async (hash: string) => studium.screenStore.file(id, hash);
    const blocks: DrivePageBlock[] = [];
    const walk = async (ids: string[], depth: number) => {
      for (const bid of ids) {
        const x = s.blocks.get(bid);
        if (x === undefined || x.removed === true) continue;
        const one: DrivePageBlock = { id: bid, kind: x.kind, version: x.version, depth };
        if (x.title !== undefined) one.title = x.title;
        if (x.collapsed === true) one.collapsed = true;
        if (x.learner !== undefined) one.original = x.learner.original;
        if (x.content.text !== undefined) one.text = x.content.text;
        else if (x.content.hash !== undefined) {
          const bytes = await read(x.content.hash);
          one.bytes = bytes.length;
          const text = asText(bytes.subarray(0, MAX_FILE_BYTES));
          if (text !== undefined) {
            one.text = text;
            if (bytes.length > MAX_FILE_BYTES) one.truncated = true;
          }
        } else if (x.learner !== undefined) one.text = x.learner.original;
        blocks.push(one);
        if (x.kind === 'group') await walk(x.children, depth + 1);
      }
    };
    await walk(s.root, 0);
    const files: DrivePageFile[] = [];
    for (const [path, f] of s.assets) {
      const bytes = await read(f.hash);
      const one: DrivePageFile = { path, line: f.line, bytes: bytes.length };
      const text = asText(bytes.subarray(0, MAX_FILE_BYTES));
      if (text !== undefined) {
        one.text = text;
        if (bytes.length > MAX_FILE_BYTES) one.truncated = true;
      }
      files.push(one);
    }
    const removed = [...s.blocks.values()].filter((x) => x.removed === true).map((x) => x.id);
    const body: DrivePageResponse = { sessionId: id, atLine, blocks, removed, files };
    send(res, 200, body);
    return true;
  }

  return false;
}

async function states(hub: Hub, projectId: string): Promise<DriveSessionState[]> {
  const ids = new Set(hub.projectSessions(projectId));
  const out: DriveSessionState[] = [];
  for (const s of hub.listSessions()) {
    if (!ids.has(s.sessionId)) continue;
    out.push({
      ...s,
      lines: await hub.lineCount(s.sessionId),
      running: hub.isRunning(s.sessionId),
    });
  }
  return out;
}

/** 是 UTF-8 文字就解出来（截断处的半个字不算坏）；不是就不给。 */
function asText(b: Buffer): string | undefined {
  if (b.includes(0)) return undefined;
  const text = b.toString('utf8');
  const bad = text.indexOf('�');
  return bad === -1 || bad >= text.length - 2 ? text.replace(/�+$/, '') : undefined;
}

function int(q: URLSearchParams, name: string): number | undefined {
  const v = q.get(name);
  if (v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new BadRequestError(`${name} 要是非负整数`);
  return n;
}

function send(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
