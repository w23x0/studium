// 项目页的对话列表与进度：把项目里的对话按学习状态分成 进行中 · 没学完 · 学完了 · 其他（谈话、复盘、写产出），
// 每组里岔出去补的、接着学的缩进在来源那段下面（来源在别的组时不缩进、照样标来历）。纯函数，单测覆盖。
import type { LoopBrief, ProjectOverview, SessionSummary } from '../shared/protocol.ts';
import { taskRows, type TaskRow } from './relations-model.ts';

export type ChatGroupName = 'inProgress' | 'unclosed' | 'closed' | 'other';

/** 进行中的学习里细分：正在学 · 先放一放 · 等岔出去补的那段学完回来。 */
export type LoopPhase = 'active' | 'shelved' | 'waitingFork';

export interface ChatRow extends TaskRow {
  /** 学习对话的概要（项目概览里有的才有）。 */
  brief?: LoopBrief;
  phase?: LoopPhase;
}

export interface ChatGroup {
  name: ChatGroupName;
  rows: ChatRow[];
}

/** 组的先后。 */
export const GROUP_ORDER: readonly ChatGroupName[] = ['inProgress', 'unclosed', 'closed', 'other'];

type Groups = ProjectOverview['groups'];

/** 各组里的学习按 id 找概要，并记下在哪一组。 */
function briefs(g: Groups): Map<string, { brief: LoopBrief; phase?: LoopPhase }> {
  const out = new Map<string, { brief: LoopBrief; phase?: LoopPhase }>();
  for (const b of g.inProgress) out.set(b.sessionId, { brief: b, phase: 'active' });
  for (const b of g.shelved ?? []) out.set(b.sessionId, { brief: b, phase: 'shelved' });
  for (const b of g.waitingFork ?? []) out.set(b.sessionId, { brief: b, phase: 'waitingFork' });
  for (const b of [...g.closed, ...g.unclosed]) out.set(b.sessionId, { brief: b });
  return out;
}

function groupOf(s: SessionSummary, b: LoopBrief | undefined): ChatGroupName {
  if (s.kind !== 'loop') return 'other';
  // 刚开、概览还没读到的学习：先算进行中
  if (b === undefined || b.status === 'in_progress') return 'inProgress';
  return b.status === 'closed' ? 'closed' : 'unclosed';
}

/**
 * 项目里的对话（学习、谈话、写产出）分组；空的组不列。每组顶层新开的在前。
 * 主对话不在里面（项目页的输入框就是它的入口）。
 */
export function chatGroups(tasks: SessionSummary[], groups: Groups): ChatGroup[] {
  const byId = briefs(groups);
  const split = new Map<ChatGroupName, SessionSummary[]>(GROUP_ORDER.map((n) => [n, []]));
  for (const s of tasks) {
    if (s.kind === 'main') continue;
    split.get(groupOf(s, byId.get(s.sessionId)?.brief))?.push(s);
  }
  return GROUP_ORDER.flatMap((name) => {
    const list = split.get(name) ?? [];
    if (list.length === 0) return [];
    const rows = taskRows(list, { newestFirst: true }).map((r): ChatRow => {
      const found = byId.get(r.session.sessionId);
      return {
        ...r,
        ...(found !== undefined ? { brief: found.brief } : {}),
        ...(name === 'inProgress' ? { phase: found?.phase ?? 'active' } : {}),
      };
    });
    return [{ name, rows }];
  });
}

/** 顶部进度：学完几段 · 进行中几段（含先放一放、等补完回来的） · 没学完几段。 */
export interface Progress {
  closed: number;
  inProgress: number;
  unclosed: number;
}

export function progressOf(g: Groups): Progress {
  return {
    closed: g.closed.length,
    inProgress: g.inProgress.length + (g.shelved?.length ?? 0) + (g.waitingFork?.length ?? 0),
    unclosed: g.unclosed.length,
  };
}
