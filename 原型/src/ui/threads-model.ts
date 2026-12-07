// 讨论串列表转换（支持动态归入项目的 projectId 与历史结束标记）。
import type { SessionSummary } from '../shared/protocol.ts';
import { sessionActivityAt } from '../shared/session-activity.ts';
import { threadGroup, type ThreadGroup } from '../shared/threads.ts';

export type { ThreadGroup };

export interface ThreadRow {
  id: string;
  title: string;
  at: string;
  latestRouteNote?: string;
}

export function threadGroups(
  sessions: readonly SessionSummary[],
  projectId: string,
): Record<ThreadGroup, ThreadRow[]> {
  const out: Record<ThreadGroup, ThreadRow[]> = { open: [], ended: [] };
  for (const s of sessions) {
    if ((s.projectId ?? s.parent) !== projectId || s.kind !== 'loop') continue;
    out[threadGroup(s)].push({
      id: s.sessionId,
      title: s.title,
      at: sessionActivityAt(s),
      ...(s.latestRouteNote !== undefined ? { latestRouteNote: s.latestRouteNote } : {}),
    });
  }
  for (const g of Object.values(out)) g.sort((a, b) => b.at.localeCompare(a.at));
  return out;
}

export function threadStatus(
  sessions: readonly SessionSummary[],
  id: string,
): { title: string; group: ThreadGroup } | undefined {
  const s = sessions.find((x) => x.sessionId === id);
  if (s?.kind !== 'loop') return undefined;
  return { title: s.title, group: threadGroup(s) };
}
