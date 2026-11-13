// 旧数据：W22 前的跨次记录（W13，`cross_note`）。W22 起由学习者记忆取代，不再写；正本里的旧条目照旧留着，
// 这里只读出本项目还算数的条目，渲染成学习对话只读区的 旧跨次记录.md（里面有学习者说过的长期的话）。
import { CONVERSATION_KIND_LABELS, type SessionSummary } from '../shared/protocol.ts';
import type { CrossNote } from '../shared/records.ts';
import { localMinute } from '../shared/time.ts';
import type { Hub } from './hub.ts';

/** 一条还算数的条目：编号、记在哪个会话、那个会话属于哪个项目。 */
interface Placed {
  id: string;
  session: string;
  project: string | undefined;
  note: CrossNote;
}

/** 这个项目看得到的旧条目（本项目的 + 学习者一层的），按时间升序；被替换、撤回的与撤回本身不列。 */
async function visible(hub: Hub, project: string): Promise<Placed[]> {
  const sessions = sessionMap(hub);
  const mine: Placed[] = [];
  for (const session of hub.sessionsWith('cross_note')) {
    const p = projectIn(sessions, session);
    for (const { line, record } of await hub.records(session)) {
      if (record.type !== 'cross_note') continue;
      if (p !== project && record.scope !== 'learner') continue;
      mine.push({ id: `${session}:L${String(line)}`, session, project: p, note: record });
    }
  }
  const gone = new Set(
    mine.flatMap((x) => (x.note.replaces !== undefined ? [x.note.replaces] : [])),
  );
  return mine
    .filter((x) => x.note.kind !== 'withdraw' && !gone.has(x.id))
    .sort((a, b) => a.note.at.localeCompare(b.note.at));
}

/** 旧跨次记录的清单；本项目一条都没有 = 空串（只读区就不放这个文件）。 */
export async function renderOldNotes(hub: Hub, project: string): Promise<string> {
  const notes = await visible(hub, project);
  if (notes.length === 0) return '';
  const sessions = sessionMap(hub);
  const line = (n: Placed) => {
    const s = sessions.get(n.session);
    const who = s === undefined ? n.session : `${CONVERSATION_KIND_LABELS[s.kind]}「${s.title}」`;
    const where = n.project !== project ? '，在别的项目里' : '';
    const quote = n.note.quote !== undefined ? `“${n.note.quote}”——` : '';
    const author =
      n.note.repair === undefined ? `${who}记${where}` : `维护修正：${n.note.repair.reason}`;
    return `- ${localMinute(n.note.at)} ${quote}${n.note.text}（${author}；出处 ${n.session}:${n.note.lines.map((l) => `L${String(l)}`).join('、')}）`;
  };
  const progress = notes.filter((x) => x.note.kind === 'progress');
  const words = notes.filter((x) => x.note.kind === 'learner');
  return [
    '# 旧跨次记录',
    '',
    '记忆接上前由模型记下的进展与要求，可能含转述、推断或不准确的出处；不能整条当作学习者原话。按出处核对对象、条件和来源，当前适用性看后续对话。只追加维护修正，不再用于日常记忆。',
    '',
    '## 学到哪（旧的在前）',
    '',
    ...(progress.length > 0 ? progress.map(line) : ['（没有）']),
    '',
    '## 旧记录里的要求与反馈',
    '',
    ...(words.length > 0 ? words.map(line) : ['（没有）']),
  ].join('\n');
}

function sessionMap(hub: Hub): Map<string, SessionSummary> {
  return new Map(hub.listSessions().map((s) => [s.sessionId, s]));
}

/** 会话所属的项目（主对话 id）：沿 parent 往上找到 main；收掉、删掉的会话不在表里，算不属于任何项目。 */
export function projectIn(sessions: Map<string, SessionSummary>, id: string): string | undefined {
  let cur = sessions.get(id);
  for (let i = 0; i < 8 && cur !== undefined; i++) {
    if (cur.kind === 'main') return cur.sessionId;
    cur = cur.parent === undefined ? undefined : sessions.get(cur.parent);
  }
  return undefined;
}
