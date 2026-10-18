import { describe, expect, it } from 'vitest';
import type { LoopBrief, ProjectOverview, SessionSummary } from '../shared/protocol.ts';
import { chatGroups, progressOf } from './project-page-model.ts';
import { taskRows } from './relations-model.ts';
import { W } from './wording.ts';

const s = (
  id: string,
  at: string,
  from?: SessionSummary['from'],
  kind: SessionSummary['kind'] = 'loop',
): SessionSummary => ({
  sessionId: id,
  kind,
  title: id,
  openedAt: at,
  parent: 'main',
  ...(from !== undefined ? { from } : {}),
});

const b = (id: string, status: LoopBrief['status'], extra: Partial<LoopBrief> = {}): LoopBrief => ({
  sessionId: id,
  title: id,
  openedAt: '0',
  status,
  ...extra,
});

const groups = (g: Partial<ProjectOverview['groups']>): ProjectOverview['groups'] => ({
  inProgress: [],
  awaitingChoice: [],
  closed: [],
  unclosed: [],
  ...g,
});

describe('项目页对话列表按学习状态分组', () => {
  it('进行中含先放一放、等补完回来的；没学完、学完了各一组；谈话与写产出进其他；空组不列', () => {
    const tasks = [
      s('A', '1'),
      s('F', '2', { kind: 'fork', loop: 'A' }),
      s('P', '3'),
      s('Q', '4'),
      s('R', '5', { kind: 'resume', loop: 'Q' }),
      s('T', '6', undefined, 'talk'),
      s('O', '7', undefined, 'output'),
      s('N', '8'),
    ];
    const g = groups({
      inProgress: [b('F', 'in_progress')],
      waitingFork: [b('A', 'in_progress', { waitingFork: { forkLoopSessionId: 'F' } })],
      shelved: [b('P', 'in_progress', { shelved: { at: '3', note: '' } })],
      unclosed: [b('Q', 'unclosed')],
      closed: [b('R', 'closed')],
    });
    const out = chatGroups(tasks, g);
    expect(out.map((x) => x.name)).toEqual(['inProgress', 'unclosed', 'closed', 'other']);
    // 新开的在前；岔出去补的缩进在来源下面；概览里还没有的（N，刚开）算进行中
    expect(out[0]?.rows.map((r) => [r.session.sessionId, r.depth, r.from, r.phase])).toEqual([
      ['N', 0, undefined, 'active'],
      ['P', 0, undefined, 'shelved'],
      ['A', 0, undefined, 'waitingFork'],
      ['F', 1, 'fork', 'active'],
    ]);
    expect(out[1]?.rows.map((r) => r.session.sessionId)).toEqual(['Q']);
    // 来源在别的组：不缩进，照样标来历
    expect(out[2]?.rows.map((r) => [r.session.sessionId, r.depth, r.from])).toEqual([
      ['R', 0, 'resume'],
    ]);
    expect(out[3]?.rows.map((r) => r.session.sessionId)).toEqual(['O', 'T']);
    expect(out[1]?.rows[0]?.brief?.status).toBe('unclosed');
  });

  it('没有对话：一组都不列；主对话不进列表', () => {
    expect(chatGroups([], groups({}))).toEqual([]);
    expect(chatGroups([s('main', '0', undefined, 'main')], groups({}))).toEqual([]);
  });

  it('进度：进行中算上先放一放、等补完回来的；零的项不写', () => {
    const p = progressOf(
      groups({
        inProgress: [b('a', 'in_progress')],
        shelved: [b('b', 'in_progress')],
        closed: [b('c', 'closed'), b('d', 'closed'), b('e', 'closed')],
      }),
    );
    expect(p).toEqual({ closed: 3, inProgress: 2, unclosed: 0 });
    expect(W.progress(p)).toBe('学完 3 段 · 进行中 2');
    expect(W.progress({ closed: 0, inProgress: 0, unclosed: 0 })).toBe('');
  });

  it('顶层新开的在前，下面缩进的仍按开的先后', () => {
    const rows = taskRows(
      [
        s('A', '1'),
        s('B', '2', { kind: 'fork', loop: 'A' }),
        s('C', '3'),
        s('D', '4', { kind: 'fork', loop: 'A' }),
      ],
      { newestFirst: true },
    );
    expect(rows.map((r) => r.session.sessionId)).toEqual(['C', 'A', 'B', 'D']);
  });
});
