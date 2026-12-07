// 学习者记忆存储（深入 3：两层极简常驻时序条件账本 + 历史 W22 认识只读兼容）。
// 正本 `<数据>/memory/log.jsonl`：只追加、单写者、fsync。
// 现行写入 `ledger_batch`（双栏条目 + 1–3 行带日期/归因标签/出处的条件化电报）与 `ledger_noop`（零改动推进水位线）；
// 磁盘上旧版 `memory_batch` 原样兼容，不删不改。
import { open, mkdir, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { localMinute } from '../../shared/time.ts';

/** 认知归因四档硬标签（深入 3 & 深入 4 归因红线）。 */
export const ATTRIBUTION_TAGS = [
  '独立用出',
  '强提示算出',
  '确认代理方案/仅取结论',
  '模型推断未证实',
] as const;
export type AttributionTag = (typeof ATTRIBUTION_TAGS)[number];

/** 单行时序条件电报：时间 + 归因标签 + 条件化事实 + 可选演变简注 + 精确行号/工程日志出处。 */
export interface LedgerTelegram {
  /** YYYY-MM-DD */
  date: string;
  tag: AttributionTag;
  /** 适用条件/边界 + 核心认知状态（单行紧凑电报）。 */
  fact: string;
  /** 简短演变标签，如“初建”“排障推翻旧误解”“跨载体迁移”。 */
  change?: string;
  /** 出处坐标，如 `20261207-loop-a1b2c3:L12-L18` 或 `eng:power-800v:L3`。 */
  refs: string[];
}

/** 常驻时序条件账本的一条高价值认知锚点（双栏标题 + 最多 3 行电报）。 */
export interface LedgerEntry {
  /** 稳定条目标识（ASCII slug，如 `kcl-buck-node`）。 */
  id: string;
  /** 左栏：底层数理关系（跨项目可迁移骨架）。 */
  concept: string;
  /** 右栏：当年具体载体（首次锚定或主要工程/学科情境）。 */
  carrier: string;
  /** 按时间排序的 1–3 行条件化电报（超过 3 行须在提炼时折叠中间过渡波折）。 */
  lines: LedgerTelegram[];
}

/** 旧版认识状态枚举（保留兼容历史 JSONL 解析）。 */
export const STATUSES = ['未证实', '有观察支持', '后来适用性不清', '已被取代'] as const;
export type Status = (typeof STATUSES)[number];

export interface MemoryChange {
  path: string;
  text: string;
  base: number | null;
}

export interface MemoryAuthor {
  kind: 'tidy' | 'note' | 'repair';
  session: string;
  reason?: string;
  run?: string;
  adapter?: string;
  model?: string;
}

export type MemoryLine =
  | {
      type: 'ledger_batch';
      at: string;
      by: MemoryAuthor;
      upTo: number;
      entries: LedgerEntry[];
    }
  | {
      type: 'ledger_noop';
      at: string;
      session: string;
      run: string;
      upTo: number;
      model?: string;
      reason?: string;
    }
  | {
      type: 'memory_batch';
      at: string;
      by: MemoryAuthor;
      upTo?: number;
      changes: MemoryChange[];
    }
  | {
      type: 'memory_tidy_failed';
      at: string;
      session: string;
      run: string;
      upTo: number;
      reason: string;
    };

interface LegacyFileState {
  text: string;
  version: number;
  at: string;
}

export interface Head {
  says: string;
  scope: string;
  status: Status;
}

export class MemoryStore {
  private readonly entries = new Map<
    string,
    { entry: LedgerEntry; updatedAt: string; rev: number }
  >();
  private readonly legacyFiles = new Map<string, LegacyFileState>();
  private readonly tidied = new Map<string, { upTo: number; at: string }>();
  private readonly failed = new Map<string, { upTo: number; at: string; reason: string }>();
  private handle: FileHandle | undefined;
  private lines = 0;
  since = '';
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly dir: string) {}

  /** 当前只读记忆目录（学习串沙盒的 `只读/记忆/` 指向这里，内含 `账本.md` 及旧版归档文件）。 */
  get current(): string {
    return join(this.dir, '当前');
  }

  get workRoot(): string {
    return this.dir;
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const sincePath = join(this.dir, 'since');
    this.since = (
      await readFile(sincePath, 'utf8').catch((e: unknown) => {
        if ((e as { code?: string }).code === 'ENOENT') return '';
        throw e;
      })
    ).trim();
    if (this.since === '') {
      this.since = new Date().toISOString();
      await writeFile(sincePath, `${this.since}\n`, 'utf8');
    }
    const path = join(this.dir, 'log.jsonl');
    const text = await readFile(path, 'utf8').catch((e: unknown) => {
      if ((e as { code?: string }).code === 'ENOENT') return '';
      throw e;
    });
    const rows = text.split('\n');
    this.lines = text === '' ? 0 : text.endsWith('\n') ? rows.length - 1 : rows.length;
    rows.forEach((row, i) => {
      if (row.trim() === '') return;
      let line: MemoryLine;
      try {
        line = JSON.parse(row) as MemoryLine;
      } catch (e) {
        console.error(`记忆正本第 ${String(i + 1)} 行读不了，跳过：`, e);
        return;
      }
      this.apply(line, i + 1);
    });
    this.handle = await open(path, 'a');
    if (text !== '' && !text.endsWith('\n')) {
      await this.handle.appendFile('\n', 'utf8');
      await this.handle.sync();
    }
    await rm(join(this.dir, '草稿'), { recursive: true, force: true });
    await rm(this.current, { recursive: true, force: true });
    await mkdir(this.current, { recursive: true });
    for (const [p, f] of this.legacyFiles) {
      await writeAtomic(join(this.current, p), f.text);
    }
    await this.writeLedgerFiles();
  }

  async close(): Promise<void> {
    await this.queue;
    await this.handle?.close();
  }

  private apply(line: MemoryLine, n: number): void {
    switch (line.type) {
      case 'ledger_batch': {
        for (const e of line.entries) {
          this.entries.set(e.id, { entry: e, updatedAt: line.at, rev: n });
        }
        this.tidied.set(line.by.session, { upTo: line.upTo, at: line.at });
        this.failed.delete(line.by.session);
        return;
      }
      case 'ledger_noop': {
        this.tidied.set(line.session, { upTo: line.upTo, at: line.at });
        this.failed.delete(line.session);
        return;
      }
      case 'memory_batch': {
        for (const c of line.changes) {
          this.legacyFiles.set(c.path, { text: c.text, version: n, at: line.at });
        }
        if (line.by.kind === 'tidy' && line.upTo !== undefined) {
          this.tidied.set(line.by.session, { upTo: line.upTo, at: line.at });
        }
        return;
      }
      case 'memory_tidy_failed': {
        this.failed.set(line.session, { upTo: line.upTo, at: line.at, reason: line.reason });
        return;
      }
      default:
        return;
    }
  }

  /** 当前所有结构化账本条目快照（供增量提炼读取对照）。 */
  entriesSnapshot(): LedgerEntry[] {
    return [...this.entries.values()]
      .sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.entry.id.localeCompare(b.entry.id),
      )
      .map((x) => structuredClone(x.entry));
  }

  lastTidy(loopId: string): { upTo: number; at: string } | undefined {
    return this.tidied.get(loopId);
  }

  lastFailure(loopId: string): { upTo: number; at: string; reason: string } | undefined {
    return this.failed.get(loopId);
  }

  /** 写入一批更新后的账本条目并推进水位线。 */
  commitLedger(by: MemoryAuthor, upserts: LedgerEntry[], upTo: number): Promise<void> {
    const op = this.queue.then(async () => {
      const line: MemoryLine = {
        type: 'ledger_batch',
        at: new Date().toISOString(),
        by,
        upTo,
        entries: upserts,
      };
      await this.append(line);
      this.apply(line, this.lines);
      await this.writeLedgerFiles();
    });
    this.queue = op.catch(() => undefined);
    return op;
  }

  /** 零认知变化：不改账本，只记水位线推进。 */
  commitNoop(
    session: string,
    run: string,
    upTo: number,
    model?: string,
    reason?: string,
  ): Promise<void> {
    const op = this.queue.then(async () => {
      const line: MemoryLine = {
        type: 'ledger_noop',
        at: new Date().toISOString(),
        session,
        run,
        upTo,
        ...(model !== undefined ? { model } : {}),
        ...(reason !== undefined && reason !== '' ? { reason } : {}),
      };
      await this.append(line);
      this.apply(line, this.lines);
    });
    this.queue = op.catch(() => undefined);
    return op;
  }

  fail(session: string, run: string, upTo: number, reason: string): Promise<void> {
    const op = this.queue.then(async () => {
      const line: MemoryLine = {
        type: 'memory_tidy_failed',
        at: new Date().toISOString(),
        session,
        run,
        upTo,
        reason,
      };
      await this.append(line);
      this.apply(line, this.lines);
    });
    this.queue = op.catch(() => undefined);
    return op;
  }

  private async append(line: MemoryLine): Promise<void> {
    if (this.handle === undefined) throw new Error('记忆存储尚未初始化');
    await this.handle.appendFile(`${JSON.stringify(line)}\n`, 'utf8');
    await this.handle.sync();
    this.lines += 1;
  }

  /**
   * 渲染第 1 层常驻时序条件账本（`只读/记忆/账本.md` 与新串首轮直附共用）。
   * 保持极度精炼：无散文总结，要核对当年怎么卡住、怎么解开，直接按 `出处` 调 `read_slice` 一跳读双边切片。
   */
  ledgerText(): string {
    const active = [...this.entries.values()].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.entry.id.localeCompare(b.entry.id),
    );
    const legacyFacts: { path: string; head: Head; at: string }[] = [];
    for (const [p, f] of this.legacyFiles) {
      if (!p.startsWith('认识/')) continue;
      const h = parseHead(f.text);
      if (typeof h !== 'string' && h.status !== '已被取代') {
        legacyFacts.push({ path: p, head: h, at: f.at });
      }
    }

    const out: string[] = [
      '# 常驻时序条件账本',
      '',
      '用法与铁律：本账本全量常驻，仅记录高价值认知锚点（双栏标题：`底层数理关系｜当年具体载体` + 1–3 行时序条件电报）。',
      '- **当前目标优先（反契诃夫之枪）**：本串现场的目标与学习者当场表现永远优先于旧账本；严禁为展示“我记得你”而强行翻旧账或主动出复查题。',
      '- **需要具体上下文时一跳回读**：看到直接相关的条目且确需核对当年原貌时，按行尾 `出处` 调 `read_slice` 读取双边原文切片。',
      '',
    ];

    if (active.length === 0 && legacyFacts.length === 0) {
      out.push('（尚无常驻账本条目）');
      return out.join('\n');
    }

    for (const { entry } of active) {
      out.push(`- **${entry.concept}｜${entry.carrier}** (\`${entry.id}\`)`);
      for (const l of entry.lines) {
        const change = l.change !== undefined && l.change !== '' ? `（${l.change}）` : '';
        out.push(`  - [${l.date}] [${l.tag}] ${l.fact}${change} · 出处: ${l.refs.join(', ')}`);
      }
    }

    if (legacyFacts.length > 0) {
      out.push('', '## 早期归档认识（2026-12-07 前旧格式只读保留，详文在 `只读/记忆/认识/`）', '');
      for (const x of legacyFacts) {
        out.push(
          `- ${x.head.says}｜范围：${x.head.scope}｜状态：${x.head.status}｜更新 ${localMinute(x.at)}（\`只读/记忆/${x.path}\`）`,
        );
      }
    }

    return out.join('\n');
  }

  refreshIndex(): Promise<void> {
    const op = this.queue.then(() => this.writeLedgerFiles());
    this.queue = op.catch(() => undefined);
    return op;
  }

  private async writeLedgerFiles(): Promise<void> {
    const text = `${this.ledgerText()}\n`;
    const ledgerPath = join(this.current, '账本.md');
    const old = await readFile(ledgerPath, 'utf8').catch((e: unknown) => {
      if ((e as { code?: string }).code === 'ENOENT') return undefined;
      throw e;
    });
    if (old !== text) {
      await writeAtomic(ledgerPath, text);
      await writeAtomic(join(this.current, '索引.md'), text);
    }
  }
}

export function parseHead(text: string): Head | string {
  const m = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text.replace(/\r\n/g, '\n'));
  if (m?.[1] === undefined) {
    return '开头要有 --- 包起来的三行：说的是 / 范围 / 现在';
  }
  const fields = new Map<string, string>();
  for (const row of m[1].split('\n')) {
    const kv = /^\s*([^:：]+)[:：]\s*(.*)$/.exec(row);
    if (kv?.[1] !== undefined && kv[2] !== undefined) fields.set(kv[1].trim(), kv[2].trim());
  }
  const says = fields.get('说的是') ?? '';
  const scope = fields.get('范围') ?? '';
  const status = fields.get('现在') ?? '';
  if (says === '' || scope === '') return '开头三行里 说的是、范围 都要写';
  if (!(STATUSES as readonly string[]).includes(status)) {
    return `开头的 现在 只能是：${STATUSES.join(' / ')}`;
  }
  return { says, scope, status: status as Status };
}

async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.写入中`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, path);
}
