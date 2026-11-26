// 驱动工具连的“实例”：一个跑着的 Studium 核心。两种：
//   own      —— 驱动工具自己起的副本（拷一份数据或空数据、另一个端口与口令），down 时关掉；
//   attached —— 接上已经在跑的核心（默认是正式服务），down 只关陪跑的浏览器、不动核心。
// 登记在 <原型>/var-drive/<名字>/instance.json；var-drive/current 记最近用的那个。
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cp, readFile, rm, truncate } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, DriveError } from './client.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const RUNS = join(ROOT, 'var-drive');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');

export interface Instance {
  name: string;
  kind: 'own' | 'attached';
  url: string;
  token: string;
  /** own：副本的数据目录；attached：知道的话记上（读口令用）。 */
  dataDir?: string;
  /** own：数据从哪拷来（空数据没有）。 */
  copiedFrom?: string;
  /** own：拷数据的时刻；之前的续接凭据接上时分叉（STUDIUM_FORK_RESUME_BEFORE）。 */
  copiedAt?: string;
  pid?: number;
  browserPid?: number;
  startedAt: string;
}

export function instanceDir(name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new DriveError(`实例名只能用字母、数字、. _ -：${name}`);
  const dir = resolve(RUNS, name);
  if (dirname(dir) !== RUNS) throw new DriveError(`实例名不能是 . 或 ..：${name}`);
  // 不沿登记目录的链接读写、停进程或删除；旧的异常登记也必须先人工核对。
  for (const p of [RUNS, dir]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st !== undefined && !st.isDirectory())
      throw new DriveError(`实例目录不是普通目录，拒绝操作：${p}`);
  }
  return dir;
}

function checkedDir(inst: Instance): string {
  const dir = instanceDir(inst.name);
  const kind: unknown = inst.kind;
  if (kind !== 'own' && kind !== 'attached') throw new DriveError(`实例登记种类无效：${inst.name}`);
  if (inst.kind === 'own') {
    const data = join(dir, 'data');
    if (inst.dataDir === undefined || resolve(inst.dataDir) !== data)
      throw new DriveError(`副本数据目录与实例登记不符，拒绝操作：${inst.name}`);
    const st = lstatSync(data, { throwIfNoEntry: false });
    if (st !== undefined && !st.isDirectory())
      throw new DriveError(`副本数据目录不是普通目录，拒绝操作：${data}`);
  }
  return dir;
}

export function load(name: string): Instance {
  const file = join(instanceDir(name), 'instance.json');
  if (!existsSync(file)) throw new DriveError(`没有这个实例：${name}（drive ls 看有哪些）`);
  const inst = JSON.parse(readFileSync(file, 'utf8')) as Instance;
  if (inst.name !== name) throw new DriveError(`实例登记名称与目录不符，拒绝操作：${name}`);
  checkedDir(inst);
  return inst;
}

export function save(inst: Instance): void {
  const dir = checkedDir(inst);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'instance.json'), `${JSON.stringify(inst, null, 2)}\n`, { mode: 0o600 });
}

export function list(): Instance[] {
  if (!existsSync(RUNS)) return [];
  return readdirSync(RUNS)
    .filter((n) => existsSync(join(RUNS, n, 'instance.json')))
    .map((n) => load(n));
}

export function setCurrent(name: string): void {
  instanceDir(name);
  mkdirSync(RUNS, { recursive: true });
  writeFileSync(join(RUNS, 'current'), `${name}\n`);
}

/** 用哪个实例：--on 给的 > STUDIUM_DRIVE > 最近用的 > 只有一个时就是它。 */
export function pick(on: string | undefined): Instance {
  const explicit = on ?? process.env.STUDIUM_DRIVE;
  if (explicit !== undefined && explicit !== '') return load(explicit);
  const cur = join(RUNS, 'current');
  const last = existsSync(cur) ? readFileSync(cur, 'utf8').trim() : '';
  // 最近用的那个已经删了（down --purge）就当没有
  if (last !== '' && existsSync(join(instanceDir(last), 'instance.json'))) return load(last);
  const all = list();
  if (all.length === 1 && all[0] !== undefined) return all[0];
  throw new DriveError(
    all.length === 0
      ? '还没有实例：先 drive up（起副本）或 drive attach（接正式服务）'
      : `有 ${String(all.length)} 个实例，用 --on 或 drive use 选一个：${all.map((x) => x.name).join('、')}`,
  );
}

export function clientOf(inst: Instance): Client {
  return new Client(inst.url, inst.token);
}

export function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // 进程不在（ESRCH）或不是我们的：都当不在
    return false;
  }
}

/** 正式数据在哪：STUDIUM_DATA > 本目录的 var > git 主工作区的 原型/var（在 worktree 里跑时）。 */
export function defaultDataDir(): string {
  if (process.env.STUDIUM_DATA !== undefined) return resolve(process.env.STUDIUM_DATA);
  const here = join(ROOT, 'var');
  if (existsSync(here)) return here;
  const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const main = /^worktree (.+)$/m.exec(out)?.[1];
  if (main !== undefined) {
    const there = join(main, basename(ROOT), 'var');
    if (existsSync(there)) return there;
  }
  throw new DriveError('找不到正式数据目录：用 --from 指定，或设 STUDIUM_DATA');
}

// ───────────── 起副本 ─────────────

export interface UpOptions {
  name: string;
  /** 从哪拷数据；不给 = 空数据。 */
  from: string | undefined;
  port?: number;
  /** 截短：会话 id → 留前几行（这之后它新开的讨论串一起拿掉）。 */
  cuts: Map<string, number>;
  /** 整个拿掉的会话。 */
  drops: string[];
  /** 数据已在（上次 down 时留着）就接着用，不重拷。 */
  keep: boolean;
  build: boolean;
}

/** 不拷的：锁、派生索引（启动时从正本重建）、口令（副本用新的）、套接字等非普通文件。 */
const SKIP_TOP = new Set(['.lock', 'token']);

export async function up(o: UpOptions): Promise<Instance> {
  const dir = instanceDir(o.name);
  if (existsSync(join(dir, 'instance.json'))) {
    const old = load(o.name);
    if (old.kind === 'attached') throw new DriveError(`${o.name} 是接上的实例，换个名字`);
    if (alive(old.pid))
      throw new DriveError(`${o.name} 还在跑（pid ${String(old.pid)}），先 drive down`);
  }
  const data = join(dir, 'data');
  let copiedFrom: string | undefined;
  let copiedAt: string | undefined;
  if (o.keep && existsSync(data)) {
    const old = existsSync(join(dir, 'instance.json')) ? load(o.name) : undefined;
    copiedFrom = old?.copiedFrom;
    copiedAt = old?.copiedAt;
  } else {
    await rm(data, { recursive: true, force: true });
    mkdirSync(data, { recursive: true });
    if (o.from !== undefined) {
      const src = resolve(o.from);
      if (!existsSync(join(src, 'sessions')))
        throw new DriveError(`${src} 不像数据目录（没有 sessions/）`);
      copiedAt = new Date().toISOString();
      copiedFrom = src;
      await cp(src, data, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (p) => {
          const rel = p.slice(src.length + 1);
          if (rel === '') return true;
          if (SKIP_TOP.has(rel) || /^index\.sqlite/.test(rel)) return false;
          const st = lstatSync(p);
          return st.isFile() || st.isDirectory() || st.isSymbolicLink();
        },
      });
      await applyCuts(data, o.cuts, o.drops);
    }
  }
  // 副本用自己的构建产物（var-drive/<名字>/dist）：正式服务读 dist/，在那里构建会换掉学习者正在用的界面
  const dist = join(dir, 'dist');
  if (o.build || !existsSync(join(dist, 'ui')) || !existsSync(join(dist, 'page-runtime'))) {
    console.error('构建界面与页面底座……');
    execFileSync(
      'npx',
      ['vite', 'build', '--logLevel', 'warn', '--outDir', join(dist, 'ui'), '--emptyOutDir'],
      { cwd: ROOT, stdio: 'inherit' },
    );
    execFileSync(
      'npx',
      [
        'vite',
        'build',
        '-c',
        'vite.runtime.config.ts',
        '--logLevel',
        'warn',
        '--outDir',
        join(dist, 'page-runtime'),
        '--emptyOutDir',
      ],
      { cwd: ROOT, stdio: 'inherit' },
    );
  }
  const port = o.port ?? (await freePort());
  const token = randomBytes(18).toString('hex');
  const log = openSync(join(dir, 'core.log'), 'a');
  const env: NodeJS.ProcessEnv = {
    ...studiumEnvFile(),
    ...process.env,
    STUDIUM_DATA: data,
    STUDIUM_PORT: String(port),
    STUDIUM_TOKEN: token,
    STUDIUM_DIST: dist,
    ...(copiedAt !== undefined ? { STUDIUM_FORK_RESUME_BEFORE: copiedAt } : {}),
  };
  delete env.STUDIUM_PUBLIC_HOSTS;
  delete env.STUDIUM_DRIVE;
  const child = spawn(TSX, ['src/core/main.ts'], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  const inst: Instance = {
    name: o.name,
    kind: 'own',
    url: `http://127.0.0.1:${String(port)}`,
    token,
    dataDir: data,
    ...(copiedFrom !== undefined ? { copiedFrom } : {}),
    ...(copiedAt !== undefined ? { copiedAt } : {}),
    ...(child.pid !== undefined ? { pid: child.pid } : {}),
    startedAt: new Date().toISOString(),
  };
  save(inst);
  await ready(inst, join(dir, 'core.log'));
  return inst;
}

/** 截短与拿掉（只在副本上做；正式数据只追加，这里改的是拷出来的文件）。 */
async function applyCuts(data: string, cuts: Map<string, number>, drops: string[]): Promise<void> {
  const sessions = join(data, 'sessions');
  const gone = new Set(drops);
  for (const [id, keep] of cuts) {
    const file = join(sessions, `${id}.jsonl`);
    if (!existsSync(file)) throw new DriveError(`--cut：没有这个会话 ${id}`);
    const text = await readFile(file, 'utf8');
    const lines = text.split('\n').filter((l, i, a) => i < a.length - 1 || l !== '');
    if (keep >= lines.length) continue;
    // 产品正本的行号不是模型内核的历史断点。现有续接凭据会加载原文件的全部后续，
    // 即使 fork 也一样；未实现各内核的准确映射前拒绝伪造回退基线。
    if (lines.some((line) => (JSON.parse(line) as { type?: string }).type === 'model_session')) {
      throw new DriveError(
        '--cut 暂不支持已有模型历史的会话：只裁产品日志仍会续接未裁的 SDK/Pi 历史。请用完整副本或从空项目重放原输入。',
      );
    }
    const kept = lines.slice(0, keep);
    const lastAt = (JSON.parse(kept.at(-1) ?? '{}') as { at?: string }).at;
    await truncate(file, Buffer.byteLength(kept.map((l) => `${l}\n`).join('')));
    // 截掉的那段里新开的讨论串（挂在它下面、开得比留下的最后一行晚）一起拿掉，往下递归
    if (lastAt !== undefined) for (const c of children(sessions, id, lastAt)) gone.add(c);
  }
  for (const id of gone) {
    rmSync(join(sessions, `${id}.jsonl`), { force: true });
    rmSync(join(data, 'sandbox', id), { recursive: true, force: true });
    rmSync(join(data, 'screens', id), { recursive: true, force: true });
  }
}

function children(sessions: string, parent: string, after: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(sessions)) {
    if (!f.endsWith('.jsonl')) continue;
    const first = readFileSync(join(sessions, f), 'utf8').split('\n', 1)[0] ?? '';
    let opened: { type?: string; parent?: string; at?: string; sessionId?: string };
    try {
      opened = JSON.parse(first) as typeof opened;
    } catch {
      // 开头一行坏了的不是我们要找的讨论串：跳过
      continue;
    }
    if (
      opened.type === 'session_opened' &&
      opened.parent === parent &&
      opened.at !== undefined &&
      opened.at > after &&
      opened.sessionId !== undefined
    ) {
      out.push(opened.sessionId, ...children(sessions, opened.sessionId, opened.at));
    }
  }
  return out;
}

/** 正式服务的额外环境变量（~/.config/studium.env，如 pi 联网的 MCP 配置）：副本也照着用；命令行里的优先。 */
function studiumEnvFile(): Record<string, string> {
  const file = join(homedir(), '.config', 'studium.env');
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(raw);
    if (m?.[1] === undefined || m[2] === undefined) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

async function ready(inst: Instance, logFile: string): Promise<void> {
  const client = clientOf(inst);
  for (let i = 0; i < 120; i++) {
    if (await client.ping()) return;
    if (!alive(inst.pid)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const tail = existsSync(logFile)
    ? readFileSync(logFile, 'utf8').split('\n').slice(-20).join('\n')
    : '';
  throw new DriveError(`核心没起来（${inst.url}）。日志最后几行：\n${tail}`);
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => {
        if (typeof a === 'object' && a !== null) ok(a.port);
        else fail(new Error('拿不到空闲端口'));
      });
    });
  });
}

// ───────────── 接上已在跑的核心 ─────────────

export async function attach(o: {
  name: string;
  url: string;
  token?: string;
  dataDir?: string;
}): Promise<Instance> {
  const dataDir = o.dataDir ?? (o.token === undefined ? defaultDataDir() : undefined);
  const token =
    o.token ??
    process.env.STUDIUM_TOKEN ??
    (dataDir !== undefined && existsSync(join(dataDir, 'token'))
      ? readFileSync(join(dataDir, 'token'), 'utf8').trim()
      : undefined);
  if (token === undefined) throw new DriveError('不知道口令：用 --token 给，或 --data 指数据目录');
  const inst: Instance = {
    name: o.name,
    kind: 'attached',
    url: o.url.replace(/\/$/, ''),
    token,
    ...(dataDir !== undefined ? { dataDir } : {}),
    startedAt: new Date().toISOString(),
  };
  if (!(await clientOf(inst).ping())) throw new DriveError(`${inst.url} 连不上或口令不对`);
  save(inst);
  return inst;
}

// ───────────── 关 ─────────────

export async function down(inst: Instance, purge: boolean): Promise<string[]> {
  checkedDir(inst);
  const said: string[] = [];
  if (alive(inst.browserPid)) {
    process.kill(inst.browserPid as number, 'SIGTERM');
    said.push('陪跑浏览器已关');
  }
  if (inst.kind === 'own' && alive(inst.pid)) {
    const pid = inst.pid as number;
    // 核心收到 SIGTERM 会等正在跑的轮结束再关；等不及就强关（副本数据，丢一轮无妨）
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 500));
    if (alive(pid)) {
      process.kill(pid, 'SIGKILL');
      said.push('核心 15 秒没退，已强关');
    } else said.push('核心已关');
  }
  const rest: Instance = { ...inst };
  delete rest.browserPid;
  delete rest.pid;
  if (purge) {
    // 等进程退出后再核对一次；最终删除始终限于 RUNS 下这个直接子目录。
    const dir = checkedDir(inst);
    // SDK 目录的路径编码会把 a_b、a-b 等不同实例合到一处，前缀也不能证明会话归属。
    // 这里仅清当前实例；SDK 续接缓存保留，不能按目录名递归删除其他实例的历史。
    rmSync(dir, { recursive: true, force: true });
    said.push(inst.kind === 'own' ? '副本数据与登记已删（SDK 续接缓存保留）' : '登记已删');
  } else save(rest);
  return said;
}
