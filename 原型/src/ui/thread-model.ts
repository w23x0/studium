// 正本记录（含热分叉继承前缀） → 界面单栏时间线消息列表。纯函数。
import type { LineageView } from '../shared/protocol.ts';
import type { MessageImage } from '../shared/protocol-images.ts';
import type { MessageQuote, NumberedRecord, SnapshotImage } from '../shared/records.ts';
import type { ThreadGroup } from '../shared/threads.ts';
import { processGroups, type ProcessGroup } from './process-model.ts';
import { WT } from './wording-tools.ts';

export interface InstructionsChangeCard {
  line: number;
  scope: 'global' | 'project';
  rev: number;
  prevText: string;
  text: string;
  undone: boolean;
}

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  /** 物理行号（热分叉继承消息为母串行号）。 */
  line: number;
  /** 物理所属会话 id（热分叉继承消息指向母串）。 */
  sessionId?: string;
  inherited?: true;
  at?: string;
  edited?: true;
  reaction?: string;
  editable?: true;
  quotes?: MessageQuote[];
  images?: MessageImage[];
  process?: ProcessGroup;
  card?: { sessionId: string; title: string; group?: ThreadGroup };
  instructionsCard?: InstructionsChangeCard;
  routeNote?: string;
  forkDivider?: { parentSessionId: string; parentTitle: string; line: number };
  failed?: boolean;
}

export interface UiContext {
  sessionId?: string;
  inherited?: NumberedRecord[];
  lineage?: LineageView;
  running?: boolean;
  thinking?: string;
  titleOf?: (sessionId: string) => string | undefined;
  statusOf?: (sessionId: string) => { title: string; group: ThreadGroup } | undefined;
}

function rowKey(sessionId: string | undefined, line: number): string {
  return `${sessionId ?? ''}:${String(line)}`;
}

function editsOf(
  records: readonly NumberedRecord[],
  defaultSessionId?: string,
): {
  text: Map<string, string>;
  hidden: Set<string>;
} {
  const text = new Map<string, string>();
  const hidden = new Set<string>();
  for (const { line, record: r, originSessionId } of records) {
    if (r.type !== 'message_edited') continue;
    const sid = originSessionId ?? defaultSessionId;
    text.set(rowKey(sid, r.line), r.text);
    if (r.by === 'learner') {
      for (const x of records) {
        if ((x.originSessionId ?? defaultSessionId) !== sid) continue;
        if (x.line > r.line && x.line < line) hidden.add(rowKey(sid, x.line));
      }
    }
  }
  return { text, hidden };
}

export function lastEditable(
  records: readonly NumberedRecord[],
  running: boolean,
): number | undefined {
  if (running) return undefined;
  let lastUser: number | undefined;
  let stopped = false;
  let answered = false;
  for (const { line, record: r } of records) {
    if (r.type === 'user_message' || (r.type === 'message_edited' && r.by === 'learner')) {
      lastUser = r.type === 'user_message' ? line : r.line;
      stopped = false;
      answered = false;
    } else if (r.type === 'turn_stopped') {
      stopped = true;
      answered = false;
    } else if (r.type === 'assistant_message' && !stopped) {
      answered = true;
    }
  }
  return lastUser !== undefined && stopped && !answered ? lastUser : undefined;
}

/** 将 Markdown 正文里引用的工作区相对图片路径替换为按轮固化的快照地址 `/snapshots/<sha256>.<ext>`。 */
export function applySnapshotPaths(markdown: string, snapshots?: readonly SnapshotImage[]): string {
  if (snapshots === undefined || snapshots.length === 0) return markdown;
  const byPath = new Map(snapshots.map((s) => [s.path, `/snapshots/${s.sha256}${s.ext}`]));
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
    (full, alt: string, rawPath: string, titlePart: string | undefined) => {
      const target = byPath.get(rawPath.trim());
      if (target === undefined) return full;
      return `![${alt}](${target}${titlePart ?? ''})`;
    },
  );
}

function renderRecordSegment(
  records: readonly NumberedRecord[],
  opts: {
    prefix: string;
    inherited: boolean;
    defaultSessionId?: string;
    running: boolean;
    titleOf?: (sessionId: string) => string | undefined;
    statusOf?: (sessionId: string) => { title: string; group: ThreadGroup } | undefined;
  },
): { messages: UiMessage[]; trailingProcess?: ProcessGroup } {
  const out: UiMessage[] = [];
  const reactions = new Map<string, string>();
  const undoneInstructionKeys = new Set<string>();
  for (const { record: r, originSessionId } of records) {
    const sid = originSessionId ?? opts.defaultSessionId;
    if (r.type === 'message_reaction') reactions.set(rowKey(sid, r.line), r.emoji);
    if (r.type === 'instructions_updated' && r.undone === true) {
      if (r.undoneLine !== undefined) {
        undoneInstructionKeys.add(rowKey(sid, r.undoneLine));
      } else {
        undoneInstructionKeys.add(`${sid ?? ''}:${r.scope}:${String(r.learnerLine)}`);
      }
    }
  }
  const edits = editsOf(records, opts.defaultSessionId);
  const editable = opts.inherited ? undefined : lastEditable(records, opts.running);

  // 按物理会话分段提取过程组，避免多级分叉（A→B→C）不同会话行号比较串台，也跳过中途停止轮次遗留的孤立过程组
  const procBySession = new Map<string, { groups: ProcessGroup[]; idx: number; minLine: number }>();
  const segBySession = new Map<string, NumberedRecord[]>();
  for (const row of records) {
    const sid = row.originSessionId ?? opts.defaultSessionId ?? '';
    const arr = segBySession.get(sid) ?? [];
    arr.push(row);
    segBySession.set(sid, arr);
  }
  for (const [sid, seg] of segBySession) {
    procBySession.set(sid, { groups: processGroups(seg), idx: 0, minLine: 0 });
  }

  const takeProcessForReply = (sid: string, replyLine: number): ProcessGroup | undefined => {
    const state = procBySession.get(sid);
    if (state === undefined) return undefined;
    while (state.idx < state.groups.length) {
      const g = state.groups[state.idx];
      if (g === undefined || g.line > replyLine) break;
      if (g.endLine <= state.minLine) {
        state.idx++;
        continue;
      }
      state.idx++;
      state.minLine = replyLine;
      return g;
    }
    state.minLine = Math.max(state.minLine, replyLine);
    return undefined;
  };

  const advanceTurnBoundary = (sid: string, line: number) => {
    const state = procBySession.get(sid);
    if (state !== undefined) state.minLine = Math.max(state.minLine, line);
  };

  let canMergeAssistant = false;
  const carded = new Set<string>();
  for (const { line, record: r, originSessionId } of records) {
    const rowSession = originSessionId ?? opts.defaultSessionId;
    const key = rowKey(rowSession, line);
    if (edits.hidden.has(key)) continue;
    const sidKey = rowSession ?? '';
    const id = `${opts.prefix}${rowSession !== undefined ? `${rowSession}-` : ''}l${String(line)}`;

    switch (r.type) {
      case 'user_message':
        canMergeAssistant = false;
        out.push({
          id,
          role: 'user',
          text: edits.text.get(key) ?? r.text,
          line,
          ...(rowSession !== undefined ? { sessionId: rowSession } : {}),
          ...(opts.inherited ? { inherited: true as const } : {}),
          at: r.at,
          ...(edits.text.has(key) ? { edited: true as const } : {}),
          ...(reactions.has(key) ? { reaction: reactions.get(key) ?? '' } : {}),
          ...(editable === line ? { editable: true as const } : {}),
          ...(r.quotes !== undefined && r.quotes.length > 0 ? { quotes: r.quotes } : {}),
          ...(r.images !== undefined && r.images.length > 0 ? { images: r.images } : {}),
        });
        break;
      case 'turn_context':
      case 'context_used':
        canMergeAssistant = false;
        break;
      case 'assistant_message':
      case 'turn_failed': {
        const rawText =
          r.type === 'assistant_message'
            ? applySnapshotPaths(edits.text.get(key) ?? r.text, r.snapshots)
            : r.notice !== undefined
              ? `（这次回复没完成：${r.notice}；可以再发一次）`
              : '（这次回复没完成，可以再发一次）';
        const prev = out.at(-1);
        if (
          canMergeAssistant &&
          r.type === 'assistant_message' &&
          prev?.role === 'assistant' &&
          prev.failed !== true &&
          prev.inherited === (opts.inherited ? true : undefined) &&
          prev.sessionId === rowSession
        ) {
          prev.text += `\n\n${rawText}`;
          prev.line = line;
          advanceTurnBoundary(sidKey, line);
        } else {
          const proc =
            r.type === 'assistant_message' ? takeProcessForReply(sidKey, line) : undefined;
          if (r.type === 'turn_failed') advanceTurnBoundary(sidKey, line);
          out.push({
            id,
            role: 'assistant',
            text: rawText,
            line,
            ...(rowSession !== undefined ? { sessionId: rowSession } : {}),
            ...(opts.inherited ? { inherited: true as const } : {}),
            at: r.at,
            ...(edits.text.has(key) ? { edited: true as const } : {}),
            ...(proc !== undefined ? { process: proc } : {}),
          });
        }
        if (r.type === 'turn_failed') {
          const last = out.at(-1);
          if (last !== undefined) last.failed = true;
          canMergeAssistant = false;
        } else {
          canMergeAssistant = true;
        }
        break;
      }
      case 'instructions_updated': {
        if (r.undone === true) break;
        const isUndone =
          undoneInstructionKeys.has(key) ||
          undoneInstructionKeys.has(`${sidKey}:${r.scope}:${String(r.learnerLine)}`);
        out.push({
          id,
          role: 'system',
          text: r.scope === 'global' ? '已更新全局个人说明' : '已更新本项目说明',
          line,
          ...(rowSession !== undefined ? { sessionId: rowSession } : {}),
          instructionsCard: {
            line,
            scope: r.scope,
            rev: r.rev,
            prevText: r.prevText,
            text: r.text,
            undone: isUndone,
          },
        });
        break;
      }
      case 'route_note':
        out.push({
          id,
          role: 'system',
          text: r.text,
          line,
          routeNote: r.text,
        });
        break;
      case 'task_opened': {
        if (carded.has(r.sessionId)) break;
        carded.add(r.sessionId);
        const status = opts.statusOf?.(r.sessionId);
        if (opts.statusOf !== undefined && status === undefined) break;
        const title = status?.title ?? opts.titleOf?.(r.sessionId) ?? r.title;
        out.push({
          id,
          role: 'system',
          text: title,
          line,
          card: {
            sessionId: r.sessionId,
            title,
            ...(status !== undefined ? { group: status.group } : {}),
          },
        });
        break;
      }
      case 'turn_stopped':
        canMergeAssistant = false;
        advanceTurnBoundary(sidKey, line);
        out.push({ id, role: 'system', text: WT.stopped, line });
        break;
      default:
        break;
    }
  }
  const ownProcState = procBySession.get(opts.defaultSessionId ?? '');
  let trailingProcess: ProcessGroup | undefined;
  if (ownProcState !== undefined) {
    while (ownProcState.idx < ownProcState.groups.length) {
      const g = ownProcState.groups[ownProcState.idx++];
      if (g !== undefined && g.endLine > ownProcState.minLine) {
        trailingProcess = g;
      }
    }
  }
  return {
    messages: out,
    ...(trailingProcess !== undefined ? { trailingProcess } : {}),
  };
}

export function toUiMessages(
  records: NumberedRecord[],
  draft: string,
  ctx: UiContext = {},
): UiMessage[] {
  const out: UiMessage[] = [];
  if (ctx.inherited !== undefined && ctx.inherited.length > 0) {
    const inh = renderRecordSegment(ctx.inherited, {
      prefix: 'inh-',
      inherited: true,
      running: false,
      ...(ctx.titleOf !== undefined ? { titleOf: ctx.titleOf } : {}),
      ...(ctx.statusOf !== undefined ? { statusOf: ctx.statusOf } : {}),
    });
    out.push(...inh.messages);
    if (ctx.lineage?.kind === 'fork') {
      out.push({
        id: 'fork-divider',
        role: 'system',
        text: `从「${ctx.lineage.parentTitle}」L${String(ctx.lineage.line)} 分叉`,
        line: 0,
        forkDivider: {
          parentSessionId: ctx.lineage.parentSessionId,
          parentTitle: ctx.lineage.parentTitle,
          line: ctx.lineage.line,
        },
      });
    }
  }

  const own = renderRecordSegment(records, {
    prefix: '',
    inherited: false,
    ...(ctx.sessionId !== undefined ? { defaultSessionId: ctx.sessionId } : {}),
    running: ctx.running === true,
    ...(ctx.titleOf !== undefined ? { titleOf: ctx.titleOf } : {}),
    ...(ctx.statusOf !== undefined ? { statusOf: ctx.statusOf } : {}),
  });
  out.push(...own.messages);

  if (draft !== '' || ctx.running === true) {
    out.push({
      id: 'draft',
      role: 'assistant',
      text: draft,
      line: 0,
      ...(own.trailingProcess !== undefined ? { process: own.trailingProcess } : {}),
    });
  }
  return out;
}
