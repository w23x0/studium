// 外部工程目录只读挂载与 engineering-log.jsonl 解析（深入 4）。
// Studium 严守只读消费方定位：绝不写入外部工程目录，仅解析决策/下单/实测事实并校验归因红线。
import { existsSync, readdirSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { EngineeringDirView, EngineeringLogEntryView } from '../shared/protocol.ts';
import type { LogRecord } from '../shared/records.ts';
import { canDescend, isSecretFileName } from './model/sandbox-paths.ts';
import type { SandboxSpec } from './model/port.ts';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'build',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
]);

export interface BoundEngineeringDir {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

/** 从项目账本折叠当前生效的绑定外部工程目录。 */
export function foldEngineeringDirs(records: readonly LogRecord[]): BoundEngineeringDir[] {
  const map = new Map<string, BoundEngineeringDir>();
  for (const r of records) {
    if (r.type !== 'project_engineering_dir') continue;
    if (r.op === 'add') {
      map.set(r.id, { id: r.id, name: r.name, path: r.path, addedAt: r.at });
    } else {
      map.delete(r.id);
    }
  }
  return [...map.values()];
}

/** 校验并规范化要绑定的本机外部工程目录路径。 */
export async function validateEngineeringDirPath(
  rawPath: string,
  localScope: SandboxSpec,
  badRequest: (msg: string) => Error,
): Promise<string> {
  const trimmed = rawPath.trim();
  if (trimmed === '') throw badRequest('请填写本机工程目录路径');
  const home = homedir();
  const expanded =
    trimmed === '~' ? home : trimmed.startsWith('~/') ? join(home, trimmed.slice(2)) : trimmed;
  const candidate = resolve(expanded);
  let abs: string;
  try {
    abs = await realpath(candidate);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw badRequest(`本机没有这个目录：${candidate}`);
    }
    throw err;
  }
  const info = await stat(abs);
  if (!info.isDirectory()) throw badRequest(`这不是一个文件夹：${abs}`);
  if (abs === home) {
    throw badRequest('不能把整个家目录直接绑成工程目录；请指定具体的工程文件夹');
  }
  if (!canDescend(localScope, abs)) {
    throw badRequest(
      abs !== home && !abs.startsWith(`${home}/`)
        ? '只能绑定家目录下的工程文件夹'
        : `${abs} 包含或位于受保护目录（密钥隐藏目录或 Studium 数据目录），不能绑定`,
    );
  }
  return abs;
}

const SECRET_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
]);

/** 扫描绑定工程目录内的敏感文件（.env*、私钥等，含隐藏子目录与构建目录，最多向下 8 层），供沙盒 OS 级 denyRead 屏蔽。 */
export function collectSecretPathsInDir(rootDir: string, maxDepth = 8): string[] {
  if (!existsSync(rootDir)) return [];
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= 2000) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (isSecretFileName(e.name)) {
        found.push(full);
        continue;
      }
      if (e.isDirectory() && !SECRET_SKIP_DIRS.has(e.name)) {
        walk(full, depth + 1);
      }
    }
  };
  walk(rootDir, 0);
  return found;
}

/** 生成绑定工程目录的精简顶层入口清单（跳过构建缓存与敏感文件）。 */
export function topLevelEntries(rootDir: string, limit = 30): string[] {
  if (!existsSync(rootDir)) return [];
  try {
    return readdirSync(rootDir, { withFileTypes: true })
      .filter((e) => !IGNORED_DIRS.has(e.name) && !isSecretFileName(e.name))
      .sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
      )
      .slice(0, limit)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    return [];
  }
}

/** 解析 `<dir.path>/engineering-log.jsonl`（1-based 物理行号）。 */
export async function readEngineeringLog(
  dir: Pick<BoundEngineeringDir, 'id' | 'name' | 'path'>,
): Promise<{ totalLines: number; entries: EngineeringLogEntryView[] }> {
  const logFile = join(dir.path, 'engineering-log.jsonl');
  let raw: string;
  try {
    raw = await readFile(logFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { totalLines: 0, entries: [] };
    }
    throw err;
  }
  const rows = raw.split('\n');
  let totalLines = raw === '' ? 0 : raw.endsWith('\n') ? rows.length - 1 : rows.length;
  // 若外部进程正在追加导致文件末尾未换行的半截行尚非合法 JSON，暂不计入水位线，等写完再读
  if (totalLines > 0 && !raw.endsWith('\n')) {
    const tail = rows[totalLines - 1]?.trim() ?? '';
    if (tail !== '') {
      try {
        JSON.parse(tail);
      } catch {
        totalLines -= 1;
      }
    }
  }
  const entries: EngineeringLogEntryView[] = [];
  for (let i = 0; i < totalLines; i++) {
    const text = rows[i]?.trim() ?? '';
    if (text === '') continue;
    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
      obj = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const kind = obj.kind;
    if (kind !== 'decision' && kind !== 'order' && kind !== 'observation') continue;
    const ts = typeof obj.ts === 'string' ? obj.ts : '';
    const domain = typeof obj.domain === 'string' ? obj.domain : 'eng';
    const origin = typeof obj.origin === 'string' ? obj.origin : undefined;
    const basis = typeof obj.basis === 'string' ? obj.basis : undefined;
    entries.push({
      dirId: dir.id,
      dirName: dir.name,
      line: i + 1,
      ts,
      domain,
      kind,
      summary: summarizeEntry(kind, obj),
      ...(origin !== undefined ? { origin } : {}),
      ...(basis !== undefined ? { basis } : {}),
      raw: obj,
    });
  }
  return { totalLines, entries };
}

function summarizeEntry(
  kind: 'decision' | 'order' | 'observation',
  obj: Record<string, unknown>,
): string {
  if (kind === 'decision') {
    const fact = typeof obj.fact === 'string' ? obj.fact.trim() : '（未填决策事实）';
    const commit = typeof obj.commit === 'string' ? ` @${obj.commit.slice(0, 7)}` : '';
    return `${fact}${commit}`;
  }
  if (kind === 'order') {
    const vendor = typeof obj.vendor === 'string' ? obj.vendor : '下单';
    const proc = typeof obj.process === 'string' ? ` ${obj.process}` : '';
    const ref = typeof obj.order_ref === 'string' ? ` ${obj.order_ref}` : '';
    const dec =
      typeof obj.decision_line === 'number' ? `（基于 L${String(obj.decision_line)}）` : '';
    const units = Array.isArray(obj.units) ? ` 板号 ${obj.units.map(String).join('、')}` : '';
    return `${vendor}${proc}${ref}${dec}${units}`;
  }
  const unit = typeof obj.unit === 'string' ? obj.unit : '样机';
  const target = typeof obj.target_line === 'number' ? `（针对 L${String(obj.target_line)}）` : '';
  const measured =
    typeof obj.measured === 'object' && obj.measured !== null
      ? Object.entries(obj.measured as Record<string, unknown>)
          .slice(0, 6)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(', ')
      : '';
  const rework =
    typeof obj.rework === 'string' && obj.rework.trim() !== ''
      ? `；返修：${obj.rework.trim()}`
      : '';
  return `实测 ${unit}${target}${measured !== '' ? `：${measured}` : ''}${rework}`;
}

/** 构造项目主页展示的外部工程目录聚合视图（含最新 12 条日志动态）。 */
export async function buildEngineeringDirViews(
  dirs: readonly BoundEngineeringDir[],
): Promise<EngineeringDirView[]> {
  return Promise.all(
    dirs.map(async (d) => {
      const exists = existsSync(d.path);
      if (!exists) {
        return {
          id: d.id,
          name: d.name,
          path: d.path,
          addedAt: d.addedAt,
          exists: false,
          logLines: 0,
          recentEntries: [],
        };
      }
      const { totalLines, entries } = await readEngineeringLog(d);
      return {
        id: d.id,
        name: d.name,
        path: d.path,
        addedAt: d.addedAt,
        exists: true,
        logLines: totalLines,
        recentEntries: entries.slice(-12).reverse(),
      };
    }),
  );
}

/**
 * 若工程日志条目的 `source_ref` 指向工程目录内已入库的文件片段（如 `{ excerpt_path, start_line, end_line }`），
 * 安全提取该片段供“就此开串”首轮上下文直附（不读取敏感文件，不越出工程目录）。
 */
export async function readEngineeringSourceExcerpt(
  dirPath: string,
  rawEntry: Record<string, unknown>,
): Promise<string | undefined> {
  const ref = rawEntry.source_ref;
  if (typeof ref !== 'object' || ref === null || Array.isArray(ref)) return undefined;
  const r = ref as Record<string, unknown>;
  const relPath =
    typeof r.excerpt_path === 'string'
      ? r.excerpt_path
      : typeof r.path === 'string'
        ? r.path
        : undefined;
  if (relPath === undefined || relPath.trim() === '' || isAbsolute(relPath)) {
    if (typeof r.quote === 'string' && r.quote.trim() !== '') {
      const page = typeof r.page === 'number' ? `第 ${String(r.page)} 页 ` : '';
      return `source_ref 摘录（${page}）：「${r.quote.trim()}」`;
    }
    return undefined;
  }
  try {
    const rootReal = await realpath(dirPath);
    const fileReal = await realpath(resolve(rootReal, relPath));
    const inside = relative(rootReal, fileReal);
    if (inside === '' || inside === '..' || inside.startsWith('../') || isAbsolute(inside)) {
      return undefined;
    }
    if (isSecretFileName(basename(fileReal))) return undefined;
    const text = await readFile(fileReal, 'utf8');
    const lines = text.split('\n');
    const start = typeof r.start_line === 'number' ? Math.max(1, Math.floor(r.start_line)) : 1;
    const end =
      typeof r.end_line === 'number'
        ? Math.min(lines.length, Math.floor(r.end_line))
        : Math.min(lines.length, start + 59);
    const slice = lines
      .slice(start - 1, end)
      .map((l, idx) => `${String(start + idx)}\t${l}`)
      .join('\n');
    return `source_ref 关联文件片段（${inside}:${String(start)}-${String(end)}）：\n${slice}`;
  } catch {
    return undefined;
  }
}
