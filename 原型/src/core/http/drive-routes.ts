// 驱动接口（见 原型/驱动.md）：等项目/会话安静、读带行号原文、触发后台增量提炼。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  DriveSessionState,
  DriveTidyResponse,
  DriveTranscriptResponse,
  DriveWaitResponse,
} from '../../shared/protocol-drive.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import { BadRequestError, type Studium } from '../studium.ts';
import { renderTranscript } from '../transcript.ts';

const MAX_WAIT_MS = 240_000;
const DEFAULT_SETTLE_MS = 1500;
const POLL_MS = 200;

export async function driveRoute(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  method: string,
  hub: Hub,
  studium: Studium,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const q = url.searchParams;
  const [, a, id, b] = parts;
  if (parts.length !== 4 || id === undefined) return false;

  if (method === 'POST' && a === 'sessions' && b === 'tidy') {
    await hub.opened(id);
    await hub.idle(id);
    await studium.tidier.enqueue(id);
    const body: DriveTidyResponse = {
      sessionId: id,
      ledger: studium.memory.ledgerText(),
    };
    send(res, 200, body);
    return true;
  }

  if (method !== 'GET') return false;

  if (a === 'projects' && b === 'wait') {
    let targetIds: string[];
    if (id === '_quick') {
      targetIds = hub
        .listSessions()
        .filter((s) => s.kind === 'loop' && s.projectId === undefined && s.parent === undefined)
        .map((s) => s.sessionId);
    } else {
      const project = hub.listSessions().find((s) => s.sessionId === id);
      if (project?.kind !== 'main') throw new NotFoundError(`没有这个项目：${id}`);
      targetIds = hub.projectSessions(id);
    }
    const conn = { gone: false };
    res.on('close', () => (conn.gone = true));
    const timeout = Math.min(int(q, 'timeout') ?? 60_000, MAX_WAIT_MS);
    const settle = int(q, 'settle') ?? DEFAULT_SETTLE_MS;
    const tidy = q.get('tidy') === '1';
    const t0 = Date.now();
    let quietSince: number | undefined;
    const refreshIds = () =>
      id === '_quick'
        ? hub
            .listSessions()
            .filter((s) => s.kind === 'loop' && s.projectId === undefined && s.parent === undefined)
            .map((s) => s.sessionId)
        : hub.projectSessions(id);
    const look = () => {
      targetIds = refreshIds();
      return {
        busy: hub.busy(targetIds),
        tidying: studium.tidier.busy(),
      };
    };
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
      sessions: await states(hub, targetIds),
    };
    send(res, 200, body);
    return true;
  }

  if (a !== 'sessions') return false;

  if (b === 'transcript') {
    const opened = await hub.opened(id);
    const from = int(q, 'from') ?? 1;
    const [inherited, own] = await Promise.all([
      from === 1 ? hub.inheritedRecords(id) : Promise.resolve([]),
      hub.records(id),
    ]);
    const text = renderTranscript(
      [...inherited, ...own.filter((r) => r.line >= from)],
      (s) => hub.labelOf(s),
      opened.kind === 'main' ? '主对话' : '教学',
    );
    const body: DriveTranscriptResponse = { sessionId: id, from, lines: own.length, text };
    send(res, 200, body);
    return true;
  }

  return false;
}

async function states(hub: Hub, sessionIds: readonly string[]): Promise<DriveSessionState[]> {
  const ids = new Set(sessionIds);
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
