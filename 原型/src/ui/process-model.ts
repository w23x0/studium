// 单栏学习讨论串的过程记录：模型一轮里读了什么、想了什么、算了什么，从正本折叠成一段，附在助手回复上方。
import type { NumberedRecord } from '../shared/records.ts';

export type ProcessItem =
  { kind: 'thought'; text: string } | { kind: 'step'; text: string; failed: boolean };

export interface ProcessGroup {
  /** 这一轮过程起始记录行号。 */
  line: number;
  /** 这一轮过程最后一条记录行号（用于精确对齐对应回复，防跨轮错位）。 */
  endLine: number;
  items: ProcessItem[];
  from: string;
  to: string;
  done: boolean;
}

const STEP_MAX = 110;

export function processGroups(records: readonly NumberedRecord[]): ProcessGroup[] {
  const out: ProcessGroup[] = [];
  let cur: ProcessGroup | undefined;
  const push = (line: number, at: string, item: ProcessItem) => {
    cur ??= { line, endLine: line, items: [], from: at, to: at, done: false };
    cur.items.push(item);
    cur.endLine = line;
    cur.to = at;
  };
  const close = () => {
    if (cur === undefined) return;
    if (cur.items.length > 0) {
      cur.done = true;
      out.push(cur);
    }
    cur = undefined;
  };
  for (const { line, record: r } of records) {
    switch (r.type) {
      case 'user_message':
      case 'thread_message':
      case 'turn_context':
      case 'assistant_message':
      case 'turn_failed':
      case 'turn_stopped':
      case 'context_used':
        close();
        break;
      case 'model_raw':
        for (const item of rawItems(r.payload)) push(line, r.at, item);
        break;
      case 'sandbox_action':
        push(line, r.at, { kind: 'step', text: oneLine(r.summary), failed: !r.ok });
        break;
      case 'tool_call': {
        const text = toolStep(r.name, r.args);
        if (text !== undefined) {
          push(line, r.at, { kind: 'step', text, failed: r.isError });
        }
        break;
      }
      default:
        break;
    }
  }
  if (cur !== undefined && cur.items.length > 0) out.push(cur);
  return out;
}

export function processSummary(g: ProcessGroup): { thoughts: number; steps: number; ms: number } {
  return {
    thoughts: g.items.filter((i) => i.kind === 'thought').length,
    steps: g.items.filter((i) => i.kind === 'step').length,
    ms: Math.max(0, Date.parse(g.to) - Date.parse(g.from)),
  };
}

function rawItems(payload: unknown): ProcessItem[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const p = payload as { role?: unknown; content?: unknown };
  if (p.role !== 'assistant' || !Array.isArray(p.content)) return [];
  const out: ProcessItem[] = [];
  for (const block of p.content as Record<string, unknown>[]) {
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      const text = block.thinking.trim();
      if (text !== '') out.push({ kind: 'thought', text });
    } else if (block.type === 'tool_use') {
      const input = (block.input ?? {}) as Record<string, unknown>;
      if (block.name === 'WebSearch') {
        out.push({ kind: 'step', text: `网上检索：${oneLine(str(input.query))}`, failed: false });
      } else if (block.name === 'WebFetch') {
        out.push({ kind: 'step', text: `读取网页：${oneLine(str(input.url))}`, failed: false });
      }
    }
  }
  return out;
}

function toolStep(name: string, args: unknown): string | undefined {
  const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  switch (name) {
    case 'set_title':
      return undefined;
    case 'read_slice': {
      const fromLine = typeof a.from_line === 'number' ? a.from_line : 1;
      return `回读讨论切片：${str(a.session)} L${String(fromLine)}`;
    }
    case 'route_note':
      return `记路线路标：${oneLine(str(a.text))}`;
    case 'update_instructions':
      return a.scope === 'global' ? '更新全局个人说明' : '更新本项目说明';
    case 'materials_index':
      return str(a.material) !== '' ? `查资料目录：${str(a.material)}` : '查可读资料清单';
    case 'read_material':
      return `读资料：${str(a.material)}/${str(a.file)}`;
    case 'search_materials':
      return `搜资料：${oneLine(str(a.query))}`;
    default:
      return name;
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function oneLine(s: string): string {
  const first = (s.split('\n')[0] ?? '').replace(/\/\S*?\/sandbox\/[^/\s]+\//g, '').trim();
  return first.length > STEP_MAX ? `${first.slice(0, STEP_MAX)}…` : first;
}
