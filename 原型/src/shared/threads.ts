// 讨论串的项目归属与历史结束标记（2026-12-07 起新串无人工“结束”状态；旧记录仍兼容）。
import type { SessionSummary } from './protocol.ts';
import type { LogRecord } from './records.ts';

export type ThreadGroup = 'open' | 'ended';

export function threadGroup(s: SessionSummary): ThreadGroup {
  return s.mark !== undefined ? 'ended' : 'open';
}

export function threadEnd<T extends { record: LogRecord }>(records: readonly T[]): T | undefined {
  let end: T | undefined;
  for (const r of records) {
    switch (r.record.type) {
      case 'thread_closed':
      case 'loop_ended':
        end = r;
        break;
      case 'thread_reopened':
        end = undefined;
        break;
      default:
        break;
    }
  }
  return end;
}

export function threadEnded(records: readonly { record: LogRecord }[]): boolean {
  return threadEnd(records) !== undefined;
}

/** 会话所属项目 id：优先看动态归入的 `projectId` 或沿 `parent` 往上找到 `main` 容器账本。 */
export function projectIn(sessions: Map<string, SessionSummary>, id: string): string | undefined {
  let cur = sessions.get(id);
  for (let i = 0; i < 8 && cur !== undefined; i++) {
    if (cur.kind === 'main') return cur.sessionId;
    const nextId = cur.projectId ?? cur.parent;
    cur = nextId === undefined ? undefined : sessions.get(nextId);
  }
  return undefined;
}
