// 学习者记忆的存放（工单 W22；设计 `docs/设计/记录/学习者记忆.md`）。
// 正本 `<数据>/memory/log.jsonl`：只追加、一个写者、fsync；一行一批改动（要么都生效要么都不生效）或一次失败的整理。
// 当前内容 `<数据>/memory/当前/`（认识/、经历/、索引.md）是从正本算出的派生层：启动时整份重建，每批写入后更新。
// 按人存，不分项目。
import { open, mkdir, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { localMinute } from '../../shared/time.ts';

/** 认识的“现在算哪种”（`学习者记忆.md` §3）。 */
export const STATUSES = ['未证实', '有观察支持', '后来适用性不清', '已被取代'] as const;
export type Status = (typeof STATUSES)[number];

/** 一处改动：整份新内容；base = 改之前这个文件的版本（上次改它的那一行的行号，新建为 null）。 */
export interface MemoryChange {
  path: string;
  text: string;
  base: number | null;
}

/** 谁写的这一批：整理、学习对话中途记，或根据原始依据作维护修正。 */
export interface MemoryAuthor {
  kind: 'tidy' | 'note' | 'repair';
  /** 整理接着的 / 中途记的学习对话；维护修正则是负责修改的开发会话。 */
  session: string;
  /** 维护修正的来由；不当作学习者的新观察。 */
  reason?: string;
  /** 整理 id（`整理/<id>.jsonl` 是那一支的原始消息）。 */
  run?: string;
  adapter?: string;
  model?: string;
}

export type MemoryLine =
  | {
      type: 'memory_batch';
      at: string;
      by: MemoryAuthor;
      /** 整理才有：整理到原对话的哪一行（下次只整理这之后的）。 */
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

interface FileState {
  text: string;
  /** 上次改它的那一行的行号。 */
  version: number;
  at: string;
}

/** 认识开头三行（程序核对、索引由它生成）。 */
export interface Head {
  says: string;
  scope: string;
  status: Status;
}

/** 经历条目在索引里那一行要的会话信息（项目名、标题、最后活动）；会话没了给 undefined。 */
export type Describe = (
  loopId: string,
) => { project: string; title: string; lastAt: string } | undefined;

export class MemoryStore {
  private readonly files = new Map<string, FileState>();
  /** 每个学习对话最近一次整理成功：整理到哪一行、什么时候。 */
  private readonly tidied = new Map<string, { upTo: number; at: string }>();
  /** 每个学习对话最近一次整理失败的时间。 */
  private readonly failed = new Map<string, string>();
  private handle: FileHandle | undefined;
  private lines = 0;
  /** 记忆从什么时候开始用（首次启动时写下）：这之前结束的学习对话不自动补整理。 */
  since = '';
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly describe: Describe,
  ) {}

  /** 当前内容的目录（学习对话的 只读/记忆/ 链接到这里）。 */
  get current(): string {
    return join(this.dir, '当前');
  }

  /** 整理那一支的原始消息与草稿放在哪。 */
  get workRoot(): string {
    return this.dir;
  }

  /** 读正本、重建当前内容；打开追加写。 */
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
    // 行号 = 物理行号（版本靠它）；末尾换行之后的空串不算一行
    this.lines = text === '' ? 0 : text.endsWith('\n') ? rows.length - 1 : rows.length;
    rows.forEach((row, i) => {
      if (row === '') return;
      let line: MemoryLine;
      try {
        line = JSON.parse(row) as MemoryLine;
      } catch (e) {
        // 崩溃时没写完的一行（之后接着写时已另起一行，可能夹在中间）：跳过、留在文件里，记一句
        console.error(`记忆正本第 ${String(i + 1)} 行读不了，跳过：`, e);
        return;
      }
      this.apply(line, i + 1);
    });
    this.handle = await open(path, 'a');
    // 上次崩溃留下没写完的末行：先补一个换行，新写的另起一行，不拼进那行
    if (text !== '' && !text.endsWith('\n')) {
      await this.handle.appendFile('\n', 'utf8');
      await this.handle.sync();
    }
    // 上次被打断的整理留下的草稿
    await rm(join(this.dir, '草稿'), { recursive: true, force: true });
    await rm(this.current, { recursive: true, force: true });
    for (const [p, f] of this.files) await writeAtomic(join(this.current, p), f.text);
    await this.refreshIndex();
  }

  async close(): Promise<void> {
    await this.queue;
    await this.handle?.close();
  }

  private apply(line: MemoryLine, n: number): void {
    if (line.type === 'memory_batch') {
      for (const c of line.changes)
        this.files.set(c.path, { text: c.text, version: n, at: line.at });
      if (line.by.kind === 'tidy' && line.upTo !== undefined) {
        this.tidied.set(line.by.session, { upTo: line.upTo, at: line.at });
      }
      return;
    }
    // 不认的类型跳过（以后加的类型，旧程序读到不报错）
    if ((line as { type: string }).type === 'memory_tidy_failed') {
      this.failed.set(line.session, line.at);
    }
  }

  /** 现在的全部条目（路径 → 内容与版本）。 */
  snapshot(): Map<string, { text: string; version: number }> {
    return new Map([...this.files].map(([p, f]) => [p, { text: f.text, version: f.version }]));
  }

  text(path: string): string | undefined {
    return this.files.get(path)?.text;
  }

  version(path: string): number | null {
    return this.files.get(path)?.version ?? null;
  }

  lastTidy(loopId: string): { upTo: number; at: string } | undefined {
    return this.tidied.get(loopId);
  }

  /** 记忆覆盖的是原对话哪一段；对话最后活动时间不能代替这个边界。 */
  describeCoverage(loopId: string): string {
    const tidy = this.lastTidy(loopId);
    return tidy === undefined
      ? '尚无成功整理记录'
      : `已整理到 L${String(tidy.upTo)}（整理完成于 ${localMinute(tidy.at)}）`;
  }

  lastFailure(loopId: string): string | undefined {
    return this.failed.get(loopId);
  }

  /**
   * 写一批（一行）：每处的 base 要等于现在的版本，否则整批不写，返回被别处改过的路径（后到的重新读当前内容再改，
   * `学习者记忆.md` §6「并发」）。
   */
  commit(
    by: MemoryAuthor,
    changes: MemoryChange[],
    upTo?: number,
  ): Promise<{ conflicts: string[] }> {
    const result = this.queue.then(async () => {
      const conflicts = changes.filter((c) => this.version(c.path) !== c.base).map((c) => c.path);
      if (conflicts.length > 0) return { conflicts };
      const line: MemoryLine = {
        type: 'memory_batch',
        at: new Date().toISOString(),
        by,
        ...(upTo !== undefined ? { upTo } : {}),
        changes,
      };
      await this.append(line);
      this.apply(line, this.lines);
      for (const c of changes) await writeAtomic(join(this.current, c.path), c.text);
      await this.writeIndex();
      return { conflicts: [] };
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** 记一次失败的整理（没写半批；下次结束时连同这次一起整理）。 */
  fail(session: string, run: string, upTo: number, reason: string): Promise<void> {
    const result = this.queue.then(async () => {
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
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async append(line: MemoryLine): Promise<void> {
    if (this.handle === undefined) throw new Error('记忆还没打开');
    const text = JSON.stringify(line);
    await this.handle.appendFile(`${text}\n`, 'utf8');
    await this.handle.sync();
    this.lines += 1;
  }

  /** 总索引（程序生成）：认识每项一行，已被取代的排后；经历每条一行，新的在前。 */
  indexText(): string {
    const facts: { path: string; head: Head | undefined; at: string }[] = [];
    const episodes: { path: string; loopId: string; at: string; d: ReturnType<Describe> }[] = [];
    for (const [p, f] of this.files) {
      if (p.startsWith('认识/')) {
        const h = parseHead(f.text);
        facts.push({ path: p, head: typeof h === 'string' ? undefined : h, at: f.at });
      } else if (p.startsWith('经历/')) {
        const id = p.slice('经历/'.length).replace(/\.md$/, '');
        episodes.push({ path: p, loopId: id, at: f.at, d: this.describe(id) });
      }
    }
    facts.sort(
      (a, b) =>
        Number(a.head?.status === '已被取代') - Number(b.head?.status === '已被取代') ||
        b.at.localeCompare(a.at),
    );
    episodes.sort((a, b) => (b.d?.lastAt ?? b.at).localeCompare(a.d?.lastAt ?? a.at));
    const out = [
      '# 学习者记忆 · 总索引',
      '',
      '程序按每项认识开头的三行（说的是 / 范围 / 现在）生成，不要改这一页。认识是以前的对话整理的、可修正的起点，不是结论；要核对就按条目里的依据读原文，现场表现与它不符时以现场为准。',
      '',
      `## 认识（${String(facts.length)} 项；每行：文件｜说的是｜范围｜现在｜最后改）`,
      '',
      ...(facts.length > 0
        ? facts.map((x) =>
            x.head === undefined
              ? `- ${x.path}｜（开头三行不全）｜｜｜${localMinute(x.at)}`
              : `- ${x.path}｜${x.head.says}｜${x.head.scope}｜${x.head.status}｜${localMinute(x.at)}`,
          )
        : ['（还没有）']),
      '',
      `## 经历（${String(episodes.length)} 条，新的在前；每行：文件｜项目｜对话标题｜对话最后活动｜记忆覆盖）`,
      '',
      ...(episodes.length > 0
        ? episodes.map((x) =>
            x.d === undefined
              ? `- ${x.path}｜（对话已删）｜｜写于 ${localMinute(x.at)}｜${this.describeCoverage(x.loopId)}`
              : `- ${x.path}｜${x.d.project}｜${x.d.title}｜${localMinute(x.d.lastAt)}｜${this.describeCoverage(x.loopId)}`,
          )
        : ['（还没有）']),
    ];
    return out.join('\n');
  }

  /** 最近的经历条目（按对话最后活动，新的在前）。 */
  recentEpisodes(): { loopId: string; path: string; text: string; lastAt: string }[] {
    const out: { loopId: string; path: string; text: string; lastAt: string }[] = [];
    for (const [p, f] of this.files) {
      if (!p.startsWith('经历/')) continue;
      const loopId = p.slice('经历/'.length).replace(/\.md$/, '');
      const d = this.describe(loopId);
      if (d === undefined) continue;
      out.push({ loopId, path: p, text: f.text, lastAt: d.lastAt });
    }
    return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  /** 重写 当前/索引.md（会话标题、最后活动会变，学习对话每轮前也调）；和写批排在同一条队里。 */
  refreshIndex(): Promise<void> {
    const result = this.queue.then(() => this.writeIndex());
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async writeIndex(): Promise<void> {
    const path = join(this.current, '索引.md');
    const text = `${this.indexText()}\n`;
    const old = await readFile(path, 'utf8').catch((e: unknown) => {
      if ((e as { code?: string }).code === 'ENOENT') return undefined;
      throw e;
    });
    if (old !== text) await writeAtomic(path, text);
  }
}

/** 记忆里能写的路径：`认识/<名字>.md`、`经历/<名字>.md`；名字不含路径符号、不以点开头。 */
export function memoryPathProblem(path: string): string | undefined {
  const m = /^(认识|经历)\/([^/\\]+)\.md$/.exec(path);
  if (m?.[2] === undefined) return `${path}：只收 认识/<名字>.md 和 经历/<名字>.md`;
  if (m[2].startsWith('.') || m[2].trim() !== m[2] || m[2].length > 80) {
    return `${path}：名字不以点开头、前后不带空白、80 字以内`;
  }
  return undefined;
}

/** 认识开头的三行；不全或不对返回原因。 */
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

/** 换掉开头三行（中途记时给了新的说的是 / 范围 / 现在）。 */
export function withHead(text: string, head: Head): string {
  const body = text.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---(\n|$)/, '');
  return `---\n说的是: ${head.says}\n范围: ${head.scope}\n现在: ${head.status}\n---\n${body}`;
}

async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.写入中`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, path);
}
