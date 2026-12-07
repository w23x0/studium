// 沙盒的路径规则（工单 W4 §5.1）。模型侧与记录里的 path 一律是虚拟路径：
// 工作区里的文件 = 相对工作区（`笔记.md`）；只读的 = `只读/<name>/<相对>`（按 name 最长前缀匹配）；
// 都不是 = 绝对路径原样。各适配器都用这里，不各写一套。
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { SandboxSpec } from './port.ts';

/** 只读区在虚拟路径里的前缀。 */
const READ_ONLY = '只读';

/** abs 在 dir 之内（含 dir 本身）。 */
function within(dir: string, abs: string): boolean {
  const rel = relative(dir, abs);
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}

/** 解开符号链接后的真实路径；还不存在的部分接在最近一层存在的上级后面。解不开的链接（悬空）当作哪儿都不在。 */
function real(p: string): string {
  let head = resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...tail.reverse());
    } catch {
      if (isLink(head)) return '/\0悬空的链接';
      const up = dirname(head);
      if (up === head) return resolve(p);
      tail.push(basename(head));
      head = up;
    }
  }
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 工作区之内、又不在工作区里自建的 `只读/` 之下（那里的虚拟路径会和只读区重名）。 */
function inWorkdir(sb: SandboxSpec, abs: string): boolean {
  const work = real(sb.workdir);
  return within(work, abs) && !within(join(work, READ_ONLY), abs);
}

/** 在另给的可写目录之内（W22 记忆草稿；按解开链接后的真实路径）。 */
function inWritable(sb: SandboxSpec, abs: string): boolean {
  return (sb.writable ?? []).some((e) => within(real(e.path), abs));
}

function toPosix(p: string): string {
  return p.split('\\').join('/');
}

/**
 * 相对路径与缺省路径的起点：SDK 进程的工作目录（主对话是数据目录，W11 §5），不给就是工作区。
 * 按这里解析的路径才和框架实际读写的是同一处，再按读写范围判（主对话的相对路径会落进被挡的数据目录）。
 */
export function baseDir(sb: SandboxSpec): string {
  return sb.workdir;
}

/** 虚拟 / 相对 / 绝对路径 → 绝对路径（`..` 规范化）。 */
export function resolveSandboxPath(sb: SandboxSpec, p: string): string {
  if (isAbsolute(p)) return resolve(p);
  const norm = toPosix(p).replace(/^\.\//, '');
  if (norm === READ_ONLY || norm.startsWith(`${READ_ONLY}/`)) {
    const rest = norm.slice(READ_ONLY.length).replace(/^\//, '');
    const hit = matchReadOnly(sb, rest);
    if (hit !== undefined) {
      const tail = (hit.name === '' ? rest : rest.slice(hit.name.length)).replace(/^\//, '');
      return tail === '' ? resolve(hit.path) : resolve(join(hit.path, tail));
    }
  }
  return resolve(join(baseDir(sb), norm));
}

/** 绝对路径 → 虚拟路径（在工作区或某个只读区里）；都不是就原样返回绝对路径。 */
export function virtualPath(sb: SandboxSpec, abs: string): string {
  const p = resolve(abs);
  for (const e of sb.writable ?? []) {
    if (within(e.path, p))
      return [e.name, toPosix(relative(e.path, p))].filter((x) => x !== '').join('/');
  }
  if (within(sb.workdir, p)) {
    const rel = toPosix(relative(sb.workdir, p));
    return rel === '' ? '.' : rel;
  }
  let best: { name: string; rel: string } | undefined;
  for (const e of sb.readOnly) {
    const rel = relative(e.path, p);
    if (rel !== '' && !within(e.path, p)) continue;
    if (best === undefined || e.name.length > best.name.length) {
      best = { name: e.name, rel: toPosix(rel) };
    }
  }
  if (best === undefined) return p;
  return [READ_ONLY, best.name, best.rel].filter((s) => s !== '').join('/');
}

/** 能不能写：只在工作区与另给的可写目录之内（按解开链接后的真实路径）。 */
export function canWrite(sb: SandboxSpec, abs: string): boolean {
  const p = real(abs);
  return inWorkdir(sb, p) || inWritable(sb, p);
}

/**
 * 往下走的操作（Glob / Grep 的 path、导入本机路径）能不能做（W11 §5）：能读，而且不是任何被挡位置的祖先
 * （`~` 包着 `~/.ssh`，搜它会搜进被挡的地方）。工作区里照旧都行。
 */
export function canDescend(sb: SandboxSpec, abs: string): boolean {
  const p = real(abs);
  if (inWorkdir(sb, p) || inWritable(sb, p)) return true;
  return canRead(sb, abs) && !(sb.denyRead ?? []).some((d) => within(p, real(d)));
}

/** 只读挂载目录（含外部工程目录）内自动屏蔽的敏感凭据文件名（允许 .env.example / .sample / .template）。 */
export function isSecretFileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env') return true;
  if (
    lower.startsWith('.env.') &&
    !lower.endsWith('.example') &&
    !lower.endsWith('.sample') &&
    !lower.endsWith('.template')
  ) {
    return true;
  }
  if (
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower === 'id_rsa' ||
    lower === 'id_ed25519' ||
    lower === '.netrc' ||
    lower === '.git-credentials' ||
    lower === 'credentials.json' ||
    /^client_secret.*\.json$/.test(lower)
  ) {
    return true;
  }
  return false;
}

/** 能不能读：工作区之内，或某个只读目录 / 那个只读文件之内、又不在挡掉的位置（W11 §5）。 */
export function canRead(sb: SandboxSpec, abs: string): boolean {
  const p = real(abs);
  if (inWorkdir(sb, p) || inWritable(sb, p)) return true;
  if (isSecretFileName(basename(p))) return false;
  // 挡掉的位置在这个只读条目里面（如家目录下的 ~/.ssh、数据目录）才挡；只读条目本身在挡掉的位置里面
  // （学习对话的资料正文在数据目录里）照旧能读
  const deny = (sb.denyRead ?? []).map(real);
  return sb.readOnly.some((e) => {
    const root = real(e.path);
    return within(root, p) && !deny.some((d) => within(d, p) && within(root, d));
  });
}

/**
 * 模型自己的工具输出存档：输出太长时 Claude Code 存到配置目录下、以工作目录命名的文件夹，并叫模型去读。
 * 只放开这个工作目录自己的 tool-results，别的对话和配置目录其他地方照旧读不到。
 */
export function isOwnToolResult(sb: SandboxSpec, abs: string): boolean {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  const dir = join(config, 'projects', real(baseDir(sb)).replace(/[^a-zA-Z0-9]/g, '-'));
  const p = real(abs);
  return within(real(dir), p) && basename(dirname(p)) === 'tool-results';
}

/** rest（虚拟路径里 `只读/` 之后的部分）落在哪个只读条目上；按 name 最长前缀匹配（空 name = 整个只读区，兜底）。 */
function matchReadOnly(sb: SandboxSpec, rest: string): { name: string; path: string } | undefined {
  let best: { name: string; path: string } | undefined;
  for (const e of sb.readOnly) {
    if (e.name !== '' && rest !== e.name && !rest.startsWith(`${e.name}/`)) continue;
    if (best === undefined || e.name.length > best.name.length) best = e;
  }
  return best;
}
