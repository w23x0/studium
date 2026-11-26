// 驱动工具：让 agent（或人）从命令行驱动 Studium 的对话——起副本或接正式服务、以学习者身份发话、等全项目说完、
// 读原文与页面。说明见 原型/驱动.md；用法：npm run drive -- help
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Engine } from '../src/shared/model-settings.ts';
import type { DrivePageResponse } from '../src/shared/protocol-drive.ts';
import type { MessageQuote } from '../src/shared/records.ts';
import { runBrowser } from './drive/browser.ts';
import { DriveError, type Client } from './drive/client.ts';
import {
  alive,
  attach,
  clientOf,
  defaultDataDir,
  down,
  instanceDir,
  list,
  pick,
  save,
  setCurrent,
  up,
  type Instance,
  ROOT,
} from './drive/instance.ts';
import { collect, delta, renderDelta, renderReport, type TurnReport } from './drive/report.ts';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { openSync } from 'node:fs';

const HELP = `驱动工具（说明见 原型/驱动.md）

实例
  up [名字=test]        起副本：拷正式数据（或 --from <目录> / --empty），另起端口与口令
                        --cut <会话id>:<行数>  截到前几行（之后它新开的讨论串一起拿掉），可多次
                        --drop <会话id>  整个拿掉，可多次 · --keep 数据在就不重拷 · --port N
                        --engine claude|codex|pi · --no-browser 不开陪跑浏览器 · --build 重新构建界面
  attach [名字=prod]    接上已在跑的核心（默认正式服务 127.0.0.1:4317，口令读正式数据目录）
                        --url · --token · --data · --browser 开陪跑浏览器
  down [名字]           关（副本关核心；接上的只关陪跑浏览器）· --purge 连数据与登记一起删
  ls · use <名字> · url [会话]

看
  status                各项目、各对话：行数、在不在跑
  projects · sessions [项目]
  show <会话> [--from N]         带行号的原文
  records <会话> [--from N] [--type a,b]   原始记录（默认不含 model_raw）
  page <学习对话> [--line N] [--files]     页面上的表（--files 连全部页面文件）

动作（默认等全项目说完再打印这段时间各对话多了什么）
  new [标题]                     建项目，打印主对话 id
  say <会话> <话…|->             以学习者身份说话（- = 从标准输入读）· --quote <选中的字> 可多次 · --in <块名> 选中的字在哪块
  edit <会话> <话>               改刚发的那句并重新生成
  act <学习对话> <组件> <内容>   在页面组件上的操作
  wait <会话或项目>              只等，不发话
  delta <会话> --from N          某个对话从第 N 行起多了什么（同 say 打印的那段）
  stop <会话> · end <会话> · delete <会话>（接上的实例要 --yes）
  engine [claude|codex|pi] · model <会话> [--model M] [--effort E]

通用
  --on <实例>  --json  --timeout <秒，默认 900>  --tidy 连记忆整理一起等  --no-wait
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
    engine: { type: 'string' },
    browser: { type: 'boolean' },
    'no-browser': { type: 'boolean' },
    url: { type: 'string' },
    token: { type: 'string' },
    data: { type: 'string' },
    purge: { type: 'boolean' },
    'no-wait': { type: 'boolean' },
    timeout: { type: 'string' },
    tidy: { type: 'boolean' },
    quote: { type: 'string', multiple: true },
    in: { type: 'string' },
    line: { type: 'string' },
    files: { type: 'boolean' },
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

function engineArg(s: string): Engine {
  if (s !== 'claude' && s !== 'codex' && s !== 'pi')
    throw new DriveError('引擎是 claude、codex 或 pi');
  return s;
}

const timeoutMs = (int(v.timeout, '--timeout') ?? 900) * 1000;

/** 开陪跑浏览器（后台进程，pid 记进实例）。 */
function startBrowser(inst: Instance): Instance {
  if (alive(inst.browserPid)) return inst;
  const log = openSync(join(instanceDir(inst.name), 'browser.log'), 'a');
  const child = spawn(
    join(ROOT, 'node_modules', '.bin', 'tsx'),
    ['scripts/drive.ts', 'browser', '--on', inst.name],
    { cwd: ROOT, detached: true, stdio: ['ignore', log, log], env: process.env },
  );
  child.unref();
  const next = { ...inst, ...(child.pid !== undefined ? { browserPid: child.pid } : {}) };
  save(next);
  return next;
}

/** 发话前记下各对话行数 → 做动作 → 等全项目安静 → 这段时间多了什么。 */
async function act(
  client: Client,
  ref: string,
  doIt: (() => Promise<void>) | undefined,
): Promise<number> {
  const project = await client.projectOf(ref);
  const now = await client.wait(project, { timeoutMs: 0, settleMs: 0 });
  if (doIt !== undefined && now.busy.length > 0)
    console.error(`注意：项目里还有对话在跑（${now.busy.join('、')}），这句会排在后面`);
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

function renderPage(p: DrivePageResponse, withFiles: boolean): string {
  const lines: string[] = [];
  for (const b of p.blocks) {
    const pad = '  '.repeat(b.depth);
    const head = `${pad}▌${b.id}（${b.kind} 第${String(b.version)}版${b.collapsed === true ? '，收起' : ''}）`;
    if (b.kind === 'group') {
      lines.push(`${head}${b.title !== undefined ? `「${b.title}」` : ''}`);
      continue;
    }
    const body =
      b.text === undefined
        ? `（非文字，${String(b.bytes ?? 0)} 字节）`
        : b.kind === 'html' && !withFiles
          ? `（HTML ${String(b.bytes ?? b.text.length)} 字节，--files 看全文）`
          : b.text;
    const orig =
      b.original !== undefined && b.original !== b.text ? `\n${pad}（原话）${b.original}` : '';
    lines.push(`${head}：\n${body.replace(/^/gm, pad)}${orig}`);
  }
  if (lines.length === 0) lines.push('（页面是空的）');
  if (p.removed.length > 0) lines.push('', `拿掉的：${p.removed.join('、')}`);
  if (withFiles) {
    lines.push('', '── 辅助文件');
    for (const f of p.files) {
      lines.push(
        `\n### ${f.path}（L${String(f.line)} 改，${String(f.bytes)} 字节${f.truncated === true ? '，已截断' : ''}）`,
        f.text ?? '（非文字）',
      );
    }
  }
  return lines.join('\n');
}

async function main(): Promise<number> {
  if (cmd === undefined || cmd === 'help' || v.help === true) {
    console.log(HELP);
    return 0;
  }

  // ── 实例 ──
  if (cmd === 'up') {
    const name = args[0] ?? 'test';
    const cuts = new Map<string, number>();
    for (const c of v.cut ?? []) {
      const m = /^(.+):(\d+)$/.exec(c);
      if (m?.[1] === undefined || m[2] === undefined)
        throw new DriveError(`--cut 写成 会话id:行数：${c}`);
      cuts.set(m[1], Number(m[2]));
    }
    const port = int(v.port, '--port');
    let inst = await up({
      name,
      from: v.empty === true ? undefined : (v.from ?? defaultDataDir()),
      ...(port !== undefined ? { port } : {}),
      cuts,
      drops: v.drop ?? [],
      keep: v.keep === true,
      build: v.build === true,
    });
    setCurrent(name);
    const client = clientOf(inst);
    if (v.engine !== undefined) await client.setEngine(engineArg(v.engine));
    if (v['no-browser'] !== true) inst = startBrowser(inst);
    const engine = (await client.engine()).engine;
    out(
      inst,
      [
        `副本「${name}」已起：${inst.url}（引擎 ${engine}）`,
        `界面：${inst.url}/?token=${inst.token}`,
        `数据：${inst.dataDir ?? ''}${inst.copiedFrom !== undefined ? `（拷自 ${inst.copiedFrom}）` : '（空）'}`,
        `陪跑浏览器：${alive(inst.browserPid) ? '开着' : '没开'}`,
      ].join('\n'),
    );
    return 0;
  }
  if (cmd === 'attach') {
    const name = args[0] ?? 'prod';
    let inst = await attach({
      name,
      url: v.url ?? `http://127.0.0.1:${process.env.STUDIUM_PORT ?? '4317'}`,
      ...(v.token !== undefined ? { token: v.token } : {}),
      ...(v.data !== undefined ? { dataDir: v.data } : {}),
    });
    setCurrent(name);
    if (v.browser === true) inst = startBrowser(inst);
    out(
      inst,
      `已接上「${name}」：${inst.url}${alive(inst.browserPid) ? '（陪跑浏览器开着）' : ''}`,
    );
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
                `${i.name}\t${i.kind === 'own' ? '副本' : '接上'}\t${i.url}\t${i.kind === 'own' ? (alive(i.pid) ? '在跑' : '已关') : ''}${alive(i.browserPid) ? '\t陪跑浏览器' : ''}`,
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
  if (cmd === 'browser') {
    await runBrowser(client);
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

  // ── 看 ──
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
        : projects.map((p) => p.mainSessionId);
    const all = [];
    const text: string[] = [];
    for (const p of chosen) {
      const w = await client.wait(p, { timeoutMs: 0, settleMs: 0 });
      all.push({ project: p, ...w });
      text.push(`■ ${projects.find((x) => x.mainSessionId === p)?.title ?? p}  ${p}`);
      for (const s of w.sessions) {
        text.push(
          `  ${s.sessionId}\t${s.kind}\t「${s.title}」\t${String(s.lines)} 行${s.running ? '\t在跑' : ''}${s.mark === 'ended' ? '\t已结束' : ''}`,
        );
      }
    }
    if (cmd === 'status') {
      text.unshift(
        `实例「${inst.name}」${inst.url} · 引擎 ${(await client.engine()).engine}${alive(inst.browserPid) ? ' · 陪跑浏览器开着' : ''}`,
      );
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
  if (cmd === 'page') {
    const s = await client.resolve(need(args[0], '学习对话'));
    const p = await client.page(s.sessionId, int(v.line, '--line'));
    out(p, renderPage(p, v.files === true));
    return 0;
  }

  // ── 动作 ──
  if (cmd === 'new') {
    const id = await client.createProject(args.length > 0 ? args.join(' ') : undefined);
    out({ mainSessionId: id }, id);
    return 0;
  }
  if (cmd === 'say' || cmd === 'edit') {
    const s = await client.resolve(need(args[0], '会话'));
    let text = args.slice(1).join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    need(text.trim(), '要说的话');
    // --in <块名>：选中的字在页面上哪一块（带上那块现在的版本，同界面）
    const block = typeof v.in === 'string' && v.in.trim() !== '' ? v.in.trim() : undefined;
    const version =
      block !== undefined
        ? (await client.page(s.sessionId)).blocks.find((b) => b.id === block)?.version
        : undefined;
    if (block !== undefined && version === undefined) throw new Error(`页面上没有块 ${block}`);
    const quotes: MessageQuote[] = (v.quote ?? []).map((q) => ({
      text: q,
      ...(block !== undefined ? { block, ...(version !== undefined ? { version } : {}) } : {}),
    }));
    return act(client, s.sessionId, () =>
      cmd === 'say' ? client.say(s.sessionId, text, quotes) : client.edit(s.sessionId, text),
    );
  }
  if (cmd === 'act') {
    const s = await client.resolve(need(args[0], '学习对话'));
    const component = need(args[1], '组件名');
    const text = need(args.slice(2).join(' '), '操作内容');
    return act(client, s.sessionId, () => client.act(s.sessionId, component, text));
  }
  if (cmd === 'wait') {
    const s = await client.resolve(need(args[0], '会话或项目'));
    return act(client, s.sessionId, undefined);
  }
  if (cmd === 'stop' || cmd === 'end' || cmd === 'delete') {
    const s = await client.resolve(need(args[0], '会话'));
    if (cmd === 'delete' && inst.kind === 'attached' && v.yes !== true) {
      throw new DriveError(`「${inst.name}」是接上的真实数据，删讨论串加 --yes`);
    }
    if (cmd === 'stop') await client.stop(s.sessionId);
    if (cmd === 'end') await client.end(s.sessionId);
    if (cmd === 'delete') await client.remove(s.sessionId);
    const done = { stop: '已停', end: '已结束', delete: '已删' }[cmd];
    out({ ok: true }, `${done}：${s.sessionId}「${s.title}」`);
    return 0;
  }
  if (cmd === 'engine') {
    const r =
      args[0] !== undefined ? await client.setEngine(engineArg(args[0])) : await client.engine();
    out(r, `引擎：${r.engine}`);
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
        `引擎 ${r.engine} · 选的 ${r.selection.model ?? '默认'}${r.selection.effort !== undefined ? ` · 强度 ${r.selection.effort}` : ''}`,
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
    // 某个会话从某行起的增量（同 say 打印的那段），流水线里补看用
    const s = await client.resolve(need(args[0], '会话'));
    const d = await delta(client, s, int(v.from, '--from') ?? 1, false);
    out(d, renderDelta(d));
    return 0;
  }
  throw new DriveError(`没有这个命令：${cmd}（drive help 看用法）`);
}

main().then(
  (code) => {
    if (cmd !== 'browser') process.exit(code);
  },
  (err: unknown) => {
    console.error(err instanceof DriveError ? err.message : err);
    process.exit(1);
  },
);
