// 驱动工具：让 agent（或人）从命令行驱动 Studium 的单栏学习讨论串——起副本或接正式服务、开串/分叉/发话、
// 等对话安静、触发自然冷却增量提炼。说明见 原型/驱动.md；用法：npm run drive -- help
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { LineagePointer, MessageQuote } from '../src/shared/records.ts';
import { DriveError, type Client } from './drive/client.ts';
import {
  alive,
  attach,
  clientOf,
  defaultDataDir,
  down,
  list,
  pick,
  setCurrent,
  up,
} from './drive/instance.ts';
import { collect, delta, renderDelta, renderReport, type TurnReport } from './drive/report.ts';

const HELP = `驱动工具（说明见 原型/驱动.md）

实例
  up [名字=test]        起副本：拷正式数据（或 --from <目录> / --empty），另起端口与口令
                        --cut <会话id>:<行数> · --drop <会话id> · --keep · --port N · --build
  attach [名字=prod]    接上已在跑的核心（默认正式服务 127.0.0.1:4317）
                        --url · --token · --data
  down [名字]           关副本（--purge 连数据与登记一起删）
  ls · use <名字> · url [会话]

看
  status                各项目与快问串：行数、在不在跑
  projects · sessions [项目]
  show <会话> [--from N]         带行号的原文（含热分叉继承前缀与冻结图指针）
  records <会话> [--from N] [--type a,b]   原始记录（默认不含 model_raw）

动作（默认等跑完再打印增量）
  new [标题]                     建项目，打印项目 id
  thread <话…|->                 新开单栏学习串并发话（--project <项目> | 不填为随手快问；
                                 --spawn <会话:行号> 拆新串；--fork <会话:行号> 热分叉；--title <标题>）
  assign <快问串> <项目>         把随手快问串归入项目
  say <讨论串> <话…|->           以学习者身份发话（--quote <选中文字> 可多次）
  edit <讨论串> <话>             停止后改上一句重发
  tidy <讨论串>                  立即对该讨论串执行一次后台增量记忆提炼并打印最新账本
  wait <讨论串或项目>            等待安静
  delta <会话> --from N          查看从第 N 行起的增量
  stop <会话> · delete <讨论串>（接上的实例要 --yes）
  model <会话> [--model M] [--effort E]

通用
  --on <实例>  --json  --timeout <秒，默认 900>  --tidy 连记忆提炼一起等  --no-wait
  退出码：0 好 · 1 出错 · 2 到时限还没说完 · 3 有一轮没跑成`;

const { values: v, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    on: { type: 'string' },
    json: { type: 'boolean' },
    from: { type: 'string' },
    empty: { type: 'boolean' },
    port: { type: 'string' },
    cut: { type: 'string', multiple: true },
    drop: { type: 'string', multiple: true },
    keep: { type: 'boolean' },
    build: { type: 'boolean' },
    url: { type: 'string' },
    token: { type: 'string' },
    data: { type: 'string' },
    purge: { type: 'boolean' },
    'no-wait': { type: 'boolean' },
    timeout: { type: 'string' },
    tidy: { type: 'boolean' },
    quote: { type: 'string', multiple: true },
    project: { type: 'string' },
    spawn: { type: 'string' },
    fork: { type: 'string' },
    excerpt: { type: 'string' },
    title: { type: 'string' },
    type: { type: 'string' },
    model: { type: 'string' },
    effort: { type: 'string' },
    yes: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd, ...args] = positionals;

function int(s: string | undefined, name: string): number | undefined {
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new DriveError(`${name} 要是非负整数`);
  return n;
}

function need(s: string | undefined, what: string): string {
  if (s === undefined || s === '') throw new DriveError(`缺少${what}（drive help 看用法）`);
  return s;
}

function out(json: unknown, text: string): void {
  console.log(v.json === true ? JSON.stringify(json, null, 2) : text);
}

const timeoutMs = (int(v.timeout, '--timeout') ?? 900) * 1000;

async function parseLineageArg(
  client: Client,
  spec: string | undefined,
  excerpt?: string,
): Promise<LineagePointer | undefined> {
  if (spec === undefined) return undefined;
  const m = /^(.+):L?(\d+)$/.exec(spec.trim());
  if (m?.[1] === undefined || m[2] === undefined) {
    throw new DriveError(`来源格式应为 <会话>:<行号>，收到：${spec}`);
  }
  const s = await client.resolve(m[1]);
  return {
    sessionId: s.sessionId,
    line: Number(m[2]),
    ...(excerpt !== undefined && excerpt.trim() !== '' ? { excerpt: excerpt.trim() } : {}),
  };
}

async function act(
  client: Client,
  ref: string,
  doIt: (() => Promise<void>) | undefined,
): Promise<number> {
  const project = await client.projectOf(ref);
  const now = await client.wait(project, { timeoutMs: 0, settleMs: 0 });
  if (doIt !== undefined && now.busy.length > 0) {
    console.error(`注意：还有对话在跑（${now.busy.join('、')}），这句会排在后面`);
  }
  const before = new Map(now.sessions.map((s) => [s.sessionId, s.lines]));
  if (doIt !== undefined) await doIt();
  if (doIt !== undefined && v['no-wait'] === true) {
    out({ sent: true }, '已发出（没等）');
    return 0;
  }
  const after = await client.wait(project, { timeoutMs, tidy: v.tidy === true });
  return finish(await collect(client, before, after));
}

function finish(r: TurnReport): number {
  out(r, renderReport(r));
  if (!r.idle) return 2;
  return r.sessions.some((s) => s.failures.length > 0) ? 3 : 0;
}

async function main(): Promise<number> {
  if (cmd === undefined || cmd === 'help' || v.help === true) {
    console.log(HELP);
    return 0;
  }

  if (cmd === 'up') {
    const name = args[0] ?? 'test';
    const cuts = new Map<string, number>();
    for (const c of v.cut ?? []) {
      const m = /^(.+):(\d+)$/.exec(c);
      if (m?.[1] === undefined || m[2] === undefined) {
        throw new DriveError(`--cut 写成 会话id:行数：${c}`);
      }
      cuts.set(m[1], Number(m[2]));
    }
    const port = int(v.port, '--port');
    const inst = await up({
      name,
      from: v.empty === true ? undefined : (v.from ?? defaultDataDir()),
      ...(port !== undefined ? { port } : {}),
      cuts,
      drops: v.drop ?? [],
      keep: v.keep === true,
      build: v.build === true,
    });
    setCurrent(name);
    out(
      inst,
      [
        `副本「${name}」已起：${inst.url}`,
        `界面：${inst.url}/?token=${inst.token}`,
        `数据：${inst.dataDir ?? ''}${inst.copiedFrom !== undefined ? `（拷自 ${inst.copiedFrom}）` : '（空）'}`,
      ].join('\n'),
    );
    return 0;
  }
  if (cmd === 'attach') {
    const name = args[0] ?? 'prod';
    const inst = await attach({
      name,
      url: v.url ?? `http://127.0.0.1:${process.env.STUDIUM_PORT ?? '4317'}`,
      ...(v.token !== undefined ? { token: v.token } : {}),
      ...(v.data !== undefined ? { dataDir: v.data } : {}),
    });
    setCurrent(name);
    out(inst, `已接上「${name}」：${inst.url}`);
    return 0;
  }
  if (cmd === 'ls') {
    const all = list();
    out(
      all,
      all.length === 0
        ? '（没有实例）'
        : all
            .map(
              (i) =>
                `${i.name}\t${i.kind === 'own' ? '副本' : '接上'}\t${i.url}\t${i.kind === 'own' ? (alive(i.pid) ? '在跑' : '已关') : ''}`,
            )
            .join('\n'),
    );
    return 0;
  }
  if (cmd === 'use') {
    const name = need(args[0], '实例名');
    pick(name);
    setCurrent(name);
    out({ current: name }, `现在用「${name}」`);
    return 0;
  }

  const inst = pick(cmd === 'down' ? (args[0] ?? v.on) : v.on);
  const client = clientOf(inst);

  if (cmd === 'down') {
    const said = await down(inst, v.purge === true);
    out({ name: inst.name, said }, said.join('；') || '没有要关的');
    return 0;
  }
  if (cmd === 'url') {
    if (args[0] === undefined) {
      out({ url: `${inst.url}/?token=${inst.token}` }, `${inst.url}/?token=${inst.token}`);
      return 0;
    }
    const s = await client.resolve(args[0]);
    const url = client.uiUrl(await client.projectOf(s.sessionId), s.sessionId);
    out({ url }, url);
    return 0;
  }

  if (cmd === 'projects') {
    const ps = await client.projects();
    out(ps, ps.map((p) => `${p.mainSessionId}\t${p.title}`).join('\n') || '（没有项目）');
    return 0;
  }
  if (cmd === 'sessions' || cmd === 'status') {
    const projects = await client.projects();
    const chosen =
      args[0] !== undefined
        ? [await client.projectOf((await client.resolve(args[0])).sessionId)]
        : [...projects.map((p) => p.mainSessionId), '_quick'];
    const all = [];
    const text: string[] = [];
    for (const p of chosen) {
      const w = await client.wait(p, { timeoutMs: 0, settleMs: 0 });
      if (p === '_quick' && w.sessions.length === 0) continue;
      all.push({ project: p, ...w });
      const title =
        p === '_quick'
          ? '随手快问（未归项目）'
          : `${projects.find((x) => x.mainSessionId === p)?.title ?? p}  ${p}`;
      text.push(`■ ${title}`);
      for (const s of w.sessions) {
        text.push(
          `  ${s.sessionId}\t${s.kind}\t「${s.title}」\t${String(s.lines)} 行${s.running ? '\t在跑' : ''}${s.page !== undefined ? `\t[${s.page}]` : ''}`,
        );
      }
    }
    if (cmd === 'status') {
      text.unshift(`实例「${inst.name}」${inst.url}`);
    }
    out(all, text.join('\n') || '（没有项目）');
    return 0;
  }
  if (cmd === 'show') {
    const s = await client.resolve(need(args[0], '会话'));
    const t = await client.transcript(s.sessionId, int(v.from, '--from') ?? 1);
    out(t, t.text || '（这一段没有对话）');
    return 0;
  }
  if (cmd === 'records') {
    const s = await client.resolve(need(args[0], '会话'));
    const types = v.type?.split(',').map((x) => x.trim());
    const { records } = await client.records(s.sessionId, int(v.from, '--from') ?? 1);
    const picked = records.filter((r) =>
      types !== undefined ? types.includes(r.record.type) : r.record.type !== 'model_raw',
    );
    out(picked, picked.map((r) => `L${String(r.line)} ${JSON.stringify(r.record)}`).join('\n'));
    return 0;
  }

  if (cmd === 'new') {
    const id = await client.createProject(args.length > 0 ? args.join(' ') : undefined);
    out({ mainSessionId: id }, id);
    return 0;
  }
  if (cmd === 'thread') {
    let text = args.join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    let projectId: string | undefined;
    if (v.project !== undefined && v.project.trim() !== '') {
      const p = await client.resolve(v.project.trim());
      projectId = p.kind === 'main' ? p.sessionId : await client.projectOf(p.sessionId);
    }
    const spawnedFrom = await parseLineageArg(client, v.spawn, v.excerpt);
    const forkedFrom = await parseLineageArg(client, v.fork);
    const quotes: MessageQuote[] = (v.quote ?? []).map((q) => ({ text: q }));
    const targetScope =
      projectId ??
      (spawnedFrom !== undefined
        ? await client.projectOf(spawnedFrom.sessionId)
        : forkedFrom !== undefined
          ? await client.projectOf(forkedFrom.sessionId)
          : '_quick');
    const now = await client.wait(targetScope, { timeoutMs: 0, settleMs: 0 });
    const before = new Map(now.sessions.map((s) => [s.sessionId, s.lines]));
    const created = await client.createThread({
      ...(projectId !== undefined && projectId !== '_quick' ? { projectId } : {}),
      ...(v.title !== undefined ? { title: v.title } : {}),
      ...(text.trim() !== '' ? { text } : {}),
      ...(quotes.length > 0 ? { quotes } : {}),
      ...(spawnedFrom !== undefined ? { spawnedFrom } : {}),
      ...(forkedFrom !== undefined ? { forkedFrom } : {}),
    });
    if (text.trim() === '' || v['no-wait'] === true) {
      out(created, `${created.sessionId}\t「${created.title}」`);
      return 0;
    }
    const after = await client.wait(await client.projectOf(created.sessionId), {
      timeoutMs,
      tidy: v.tidy === true,
    });
    return finish(await collect(client, before, after));
  }
  if (cmd === 'assign') {
    const thread = await client.resolve(need(args[0], '快问串'));
    const proj = await client.resolve(need(args[1], '目标项目'));
    const projectId =
      proj.kind === 'main' ? proj.sessionId : await client.projectOf(proj.sessionId);
    const updated = await client.assignThread(thread.sessionId, projectId);
    out(updated, `已将 ${updated.sessionId} 归入项目 ${projectId}`);
    return 0;
  }
  if (cmd === 'tidy') {
    const s = await client.resolve(need(args[0], '讨论串'));
    const r = await client.tidy(s.sessionId);
    out(r, r.ledger);
    return 0;
  }
  if (cmd === 'say' || cmd === 'edit') {
    const s = await client.resolve(need(args[0], '讨论串'));
    let text = args.slice(1).join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    need(text.trim(), '要说的话');
    const quotes: MessageQuote[] = (v.quote ?? []).map((q) => ({ text: q }));
    return act(client, s.sessionId, () =>
      cmd === 'say' ? client.say(s.sessionId, text, quotes) : client.edit(s.sessionId, text),
    );
  }
  if (cmd === 'wait') {
    const s = await client.resolve(need(args[0], '讨论串或项目'));
    return act(client, s.sessionId, undefined);
  }
  if (cmd === 'stop' || cmd === 'delete') {
    const s = await client.resolve(need(args[0], '会话'));
    if (cmd === 'delete' && inst.kind === 'attached' && v.yes !== true) {
      throw new DriveError(`「${inst.name}」是接上的真实数据，删讨论串加 --yes`);
    }
    if (cmd === 'stop') await client.stop(s.sessionId);
    if (cmd === 'delete') await client.remove(s.sessionId);
    const done = { stop: '已停', delete: '已删' }[cmd];
    out({ ok: true }, `${done}：${s.sessionId}「${s.title}」`);
    return 0;
  }
  if (cmd === 'model') {
    const s = await client.resolve(need(args[0], '会话'));
    const r =
      v.model !== undefined || v.effort !== undefined
        ? await client.setModel(s.sessionId, {
            ...(v.model !== undefined ? { model: v.model } : {}),
            ...(v.effort !== undefined ? { effort: v.effort } : {}),
          })
        : await client.modelOf(s.sessionId);
    out(
      r,
      [
        `选的 ${r.selection.model ?? '默认'}${r.selection.effort !== undefined ? ` · 强度 ${r.selection.effort}` : ''}`,
        r.current !== undefined ? `上次实际用 ${r.current.model ?? '?'}` : '',
        r.pending ? '（下一轮起换）' : '',
        r.error !== undefined ? `取模型列表出错：${r.error}` : '',
        r.models.length > 0
          ? `可选：${r.models.map((m) => `${m.id}${m.isDefault === true ? '（默认）' : ''}`).join('、')}`
          : '',
      ]
        .filter((x) => x !== '')
        .join('\n'),
    );
    return 0;
  }
  if (cmd === 'delta') {
    const s = await client.resolve(need(args[0], '会话'));
    const d = await delta(client, s, int(v.from, '--from') ?? 1, false);
    out(d, renderDelta(d));
    return 0;
  }
  throw new DriveError(`没有这个命令：${cmd}（drive help 看用法）`);
}

main().then(
  (code) => {
    process.exit(code);
  },
  (err: unknown) => {
    console.error(err instanceof DriveError ? err.message : err);
    process.exit(1);
  },
);
