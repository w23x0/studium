// 一轮跑完后各对话多了什么：原文、工具、页面改动、上下文大小、失败。命令行按文字打印，--json 原样给结构。
import type { DriveSessionState, DriveWaitResponse } from '../../src/shared/protocol-drive.ts';
import type { Client } from './client.ts';

export interface SessionDelta {
  sessionId: string;
  kind: string;
  title: string;
  /** 这一轮里新开的对话。 */
  isNew: boolean;
  /** 新增的行：from..to（含）。 */
  from: number;
  to: number;
  /** 带行号的原文（同模型读到的渲染）。 */
  transcript: string;
  /** 我们的工具（页面工具、开讨论串等）：名字与有没有报错。 */
  tools: { name: string; error: boolean; line: number }[];
  /** 模型的内置工具（读写、搜索、命令）。 */
  builtins: { op: string; summary: string; ok: boolean; line: number }[];
  /** 改了哪些页面文件（null = 删了）。 */
  pageChanges: { line: number; paths: string[] }[];
  context?: { tokens: number; output: number; limit?: number };
  model?: string;
  failures: { line: number; reason: string; notice?: string }[];
  stopped: boolean;
  /** 新增记录里最早与最晚的时间（ISO）。 */
  startedAt?: string;
  endedAt?: string;
}

export interface TurnReport {
  idle: boolean;
  waitedMs: number;
  busy: string[];
  tidying: string[];
  sessions: SessionDelta[];
}

/** before：发话前各会话的行数（没有的 = 这一轮新开的）。 */
export async function collect(
  client: Client,
  before: Map<string, number>,
  after: DriveWaitResponse,
): Promise<TurnReport> {
  const sessions: SessionDelta[] = [];
  for (const s of after.sessions) {
    const was = before.get(s.sessionId) ?? 0;
    if (s.lines <= was) continue;
    sessions.push(await delta(client, s, was + 1, !before.has(s.sessionId)));
  }
  return {
    idle: after.idle,
    waitedMs: after.waitedMs,
    busy: after.busy,
    tidying: after.tidying,
    sessions,
  };
}

export async function delta(
  client: Client,
  s: Pick<DriveSessionState, 'sessionId' | 'kind' | 'title'>,
  from: number,
  isNew: boolean,
): Promise<SessionDelta> {
  const { records } = await client.records(s.sessionId, from);
  const { text, lines } = await client.transcript(s.sessionId, from);
  const d: SessionDelta = {
    sessionId: s.sessionId,
    kind: s.kind,
    title: s.title,
    isNew,
    from,
    to: lines,
    transcript: text,
    tools: [],
    builtins: [],
    pageChanges: [],
    failures: [],
    stopped: false,
  };
  for (const { line, record: r } of records) {
    d.startedAt ??= r.at;
    d.endedAt = r.at;
    switch (r.type) {
      case 'tool_call':
        d.tools.push({ name: r.name, error: r.isError, line });
        break;
      case 'sandbox_action':
        d.builtins.push({ op: r.op, summary: r.summary, ok: r.ok, line });
        break;
      case 'page_ops':
        if (r.by === 'model') {
          d.pageChanges.push({
            line,
            paths: r.ops.map((o) => `${o.op} ${o.op === 'asset' ? o.path : o.id}`),
          });
        }
        break;
      case 'page_change':
        if (r.by === 'model') {
          d.pageChanges.push({
            line,
            paths: r.files.map((f) => (f.hash === null ? `${f.path}（删）` : f.path)),
          });
        }
        break;
      case 'context_used':
        d.context = {
          tokens: r.tokens,
          output: r.output,
          ...(r.limit !== undefined ? { limit: r.limit } : {}),
        };
        break;
      case 'model_used':
        d.model = `${r.adapter}/${r.model}`;
        break;
      case 'turn_failed':
        d.failures.push({
          line,
          reason: r.reason,
          ...(r.notice !== undefined ? { notice: r.notice } : {}),
        });
        break;
      case 'turn_stopped':
        d.stopped = true;
        break;
      default:
        break;
    }
  }
  return d;
}

const KIND: Record<string, string> = { main: '主对话', loop: '学习对话', import: '导入' };

export function renderReport(r: TurnReport): string {
  const out: string[] = [];
  for (const d of r.sessions) out.push(renderDelta(d), '');
  if (r.sessions.length === 0) out.push('（这段时间没有新内容）', '');
  const secs = Math.round(r.waitedMs / 1000);
  if (r.idle) {
    out.push(
      `状态：项目已安静（等了 ${String(secs)} 秒）${r.tidying.length > 0 ? `；记忆整理还在跑：${r.tidying.join('、')}` : ''}`,
    );
  } else {
    out.push(
      `状态：等了 ${String(secs)} 秒还没停；在跑：${[...r.busy, ...r.tidying.map((t) => `${t}（记忆整理）`)].join('、')}`,
    );
  }
  return out.join('\n');
}

export function renderDelta(d: SessionDelta): string {
  const dur =
    d.startedAt !== undefined && d.endedAt !== undefined
      ? `，${String(Math.round((Date.parse(d.endedAt) - Date.parse(d.startedAt)) / 1000))} 秒`
      : '';
  const head = `── ${KIND[d.kind] ?? d.kind}「${d.title}」${d.sessionId}${d.isNew ? ' · 新开' : ''}（L${String(d.from)}–L${String(d.to)}${dur}）`;
  const out = [head];
  if (d.transcript !== '') out.push(d.transcript);
  const facts: string[] = [];
  if (d.tools.length > 0) facts.push(`工具：${tally(d.tools.map((t) => t.name))}${errs(d.tools)}`);
  if (d.builtins.length > 0) {
    const bad = d.builtins.filter((b) => !b.ok).length;
    facts.push(
      `内置：${tally(d.builtins.map((b) => b.op))}${bad > 0 ? `（${String(bad)} 次失败）` : ''}`,
    );
  }
  if (d.pageChanges.length > 0) {
    const paths = [...new Set(d.pageChanges.flatMap((p) => p.paths))];
    facts.push(`页面：${String(d.pageChanges.length)} 次改动 · ${paths.join('、') || '只挪位置'}`);
  }
  if (d.context !== undefined) {
    const lim = d.context.limit !== undefined ? ` / ${d.context.limit.toLocaleString()}` : '';
    facts.push(
      `上下文 ${d.context.tokens.toLocaleString()}${lim} token · 输出 ${d.context.output.toLocaleString()}${d.model !== undefined ? ` · ${d.model}` : ''}`,
    );
  }
  if (d.stopped) facts.push('这一轮被停止');
  for (const f of d.failures) {
    facts.push(
      `✗ L${String(f.line)} 没跑成：${f.reason}${f.notice !== undefined ? `（${f.notice}）` : ''}`,
    );
  }
  for (const f of facts) out.push(`  · ${f}`);
  return out.join('\n');
}

function tally(names: string[]): string {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].map(([k, v]) => (v > 1 ? `${k}×${String(v)}` : k)).join('、');
}

function errs(tools: { error: boolean }[]): string {
  const bad = tools.filter((t) => t.error).length;
  return bad > 0 ? `（${String(bad)} 次报错）` : '';
}
