// 会话的沙盒（深入 2、深入 3、深入 4）：
// 程序准备只读区（账本、资料、外部绑定工程目录、冻结图快照、过往对话切片）与可写工作区（预置离线科学绘图字体配置）。
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { lstat, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionSummary } from '../shared/protocol.ts';
import type { Import, Learning } from '../shared/protocol-learned.ts';
import type { NumberedRecord } from '../shared/records.ts';
import { messageImageFile } from '../shared/protocol-images.ts';
import { localMinute } from '../shared/time.ts';
import {
  collectSecretPathsInDir,
  topLevelEntries,
  type BoundEngineeringDir,
} from './engineering.ts';
import type { Hub } from './hub.ts';
import { NotFoundError } from './hub.ts';
import type { Materials } from './knowledge/materials.ts';
import type { Learned } from './learned.ts';
import { linkTarget } from './memory/tidy.ts';
import type { SandboxSpec } from './model/port.ts';
import { renderTranscript } from './transcript.ts';

const SECRET_DOTS = [
  '.ssh',
  '.gnupg',
  '.claude',
  '.claude.json',
  '.aws',
  '.netrc',
  '.git-credentials',
  '.docker',
  '.config/studium.env',
  '.config/studium-cloudflared',
  '.cloudflared',
  '.config/gh',
  '.codex',
  '.pi',
  '.gemini',
];

const TOOL_ENV = join(dirname(fileURLToPath(import.meta.url)), '../../../书库处理/.env');

const RO = {
  guide: '说明.md',
  self: '本次对话.md',
  images: '发话图片',
  snapshots: '冻结图',
  learned: '学过的记录',
  memory: '记忆',
  instructions: '全局与项目说明.md',
  threads: '本项目讨论串全表.md',
  materials: '资料',
  engineering: '工程',
} as const;

const MATERIAL_INDEX = '目录.md';

const MATPLOTLIBRC = [
  'backend: Agg',
  'font.family: sans-serif',
  'font.sans-serif: Noto Sans CJK SC, Noto Sans CJK JP, DejaVu Sans',
  'axes.unicode_minus: False',
  'figure.dpi: 160',
  'savefig.dpi: 160',
  'savefig.bbox: tight',
  '',
].join('\n');

const TRANSCRIPT_FORMAT =
  '对话原文每条以 `L行号 谁（年-月-日 时:分）：` 开头（热分叉继承前缀保留 `母串id:L行号` 原坐标），多行续行缩进 6 个空格；行号即引用地址（写 `会话id:L行号`）。学习者本人的发言只在 `学习者（` 开头的行；教学回复若内联了沙盒定量图，行尾附 `只读/冻结图/<sha256>.<ext>` 供按需 Read 核验原图。';

export function describeSandbox(sb: SandboxSpec): string {
  const materials = sb.readOnly.filter((e) => e.name.startsWith(`${RO.materials}/`)).length;
  const engDirs = sb.readOnly.filter((e) => e.name.startsWith(`${RO.engineering}/`)).length;
  return [
    '当前目录是可写工作区（已预置离线 Python 科学绘图环境 `matplotlib`/`numpy`/`scipy`/`sympy` 与中文字体配置）；`只读/` 每轮刷新，详见 `只读/说明.md`：',
    `- 只读/${RO.self}：本串完整原文（含热分叉继承前缀与行号）；只读/${RO.threads}：本项目全部讨论串目录与路标。`,
    `- 只读/${RO.memory}/账本.md：常驻时序条件账本；只读/${RO.instructions}：全局个人说明与本项目说明。`,
    `- 只读/${RO.materials}/${MATERIAL_INDEX}：可读资料 ${String(materials)} 份；只读/${RO.engineering}/${MATERIAL_INDEX}：只读挂载外部工程目录 ${String(engDirs)} 个。`,
    `- 只读/${RO.snapshots}/：历轮固化的定量图快照；只读/${RO.images}/：学习者发话附图原件。`,
  ].join('\n');
}

function guideText(root: string, materials: number, engCount: number): string {
  return [
    `只读区（${root}）：程序每轮刷新，禁止写入。当前目录为你的可写工作区（草稿、验算脚本、定量图输出如 plots/xxx.png 均写在此处）。`,
    `- 只读/${RO.guide} —— 本说明`,
    `- 只读/${RO.self} —— 本讨论串完整对话原文（长对话上下文压缩后可按行号读回）`,
    `- 只读/${RO.memory}/账本.md —— 全局常驻时序条件账本；需要看某条出处的前因后果时用 read_slice 一跳读取双边切片`,
    `- 只读/${RO.instructions} —— 全局个人说明与本项目说明（与学习者当场要求冲突时以当场为准）`,
    `- 只读/${RO.threads} —— 本项目全部未删讨论串的完整目录、派生来源与最新路标`,
    `- 只读/${RO.snapshots}/<sha256>.<ext> —— 历轮回复内联引用的沙盒定量图不可变快照`,
    `- 只读/${RO.images}/<会话id>/ —— 学习者已发送的附图原件`,
    materials > 0
      ? `- 只读/${RO.materials}/ —— 本项目可读资料 ${String(materials)} 份（清单见 ${MATERIAL_INDEX}，正文在 只读/${RO.materials}/<资料id>/）`
      : `- 只读/${RO.materials}/ —— 当前暂无静态资料`,
    engCount > 0
      ? `- 只读/${RO.engineering}/ —— 项目显式绑定的本机外部工程目录 ${String(engCount)} 个（清单见 ${MATERIAL_INDEX}，内容在 只读/${RO.engineering}/<目录名>/，严格只读；敏感密钥文件已屏蔽）`
      : `- 只读/${RO.engineering}/ —— 当前未绑定本机外部工程目录`,
    `- 只读/${RO.learned}/ —— 过往全部讨论串原文归档与外部导入学习痕迹（未验证）`,
    '',
    TRANSCRIPT_FORMAT,
  ].join('\n');
}

interface LearnedEntry {
  l: Learning;
  project: string | undefined;
  dir: string;
  base: string;
  lastAt: string;
}

export interface SandboxDeps {
  hub: () => Hub;
  learned: Learned;
  materials: Materials;
  materialLines: (ids: string[]) => Promise<string[]>;
  dataDir: string;
  snapshotsDir: string;
  scopeOf: (sessionId: string) => Promise<string[]>;
  globalInstructionsOf: () => string;
  projectInstructionsOf: (sessionId: string) => Promise<string>;
  engineeringDirsOf: (sessionId: string) => Promise<BoundEngineeringDir[]>;
  memoryDir: string;
  refreshMemoryIndex: () => Promise<void>;
  projectOf: (sessionId: string) => Promise<string | undefined>;
  deleted: (sessionId: string) => boolean;
}

export class Sandboxes {
  private readonly refreshChains = new Map<string, Promise<SandboxSpec>>();

  constructor(private readonly o: SandboxDeps) {}

  root(sessionId: string): string {
    return join(this.o.dataDir, 'sandbox', sessionId);
  }

  workdir(loopId: string): string {
    return join(this.root(loopId), '工作区');
  }

  private readOnlyRoot(loopId: string): string {
    return join(this.root(loopId), '只读');
  }

  denyRead(allDots = true, extraPaths: readonly string[] = []): string[] {
    const home = homedir();
    const dots = allDots
      ? readdirSync(home)
          .filter((n) => n.startsWith('.'))
          .map((n) => join(home, n))
      : SECRET_DOTS.map((n) => join(home, n));
    const all = [
      ...dots,
      TOOL_ENV,
      this.o.dataDir,
      `${this.o.dataDir.replace(/[/\\]+$/, '')}-备份`,
      ...extraPaths,
    ];
    return [...new Set(all.flatMap((p) => [p, realOrSelf(p)]))];
  }

  localScope(): SandboxSpec {
    return {
      workdir: join(this.o.dataDir, 'sandbox', '.本机'),
      readOnly: [{ name: '本机', path: homedir() }],
      network: false,
      commands: false,
      denyRead: this.denyRead(),
    };
  }

  async forImport(material: string): Promise<SandboxSpec> {
    const workdir = await this.o.materials.bodyDir(material);
    await mkdir(workdir, { recursive: true });
    return {
      workdir,
      readOnly: [{ name: '原件', path: await this.o.materials.originalDir(material) }],
      network: false,
      commands: true,
      denyRead: this.denyRead(false),
    };
  }

  async forLoop(loopId: string): Promise<SandboxSpec> {
    return this.refreshLoop(loopId);
  }

  async refreshLoop(loopId: string): Promise<SandboxSpec> {
    const prev =
      this.refreshChains.get(loopId) ?? Promise.resolve(undefined as unknown as SandboxSpec);
    const next = prev.then(
      () => this.refreshLoopOnce(loopId),
      () => this.refreshLoopOnce(loopId),
    );
    this.refreshChains.set(loopId, next);
    try {
      return await next;
    } finally {
      if (this.refreshChains.get(loopId) === next) this.refreshChains.delete(loopId);
    }
  }

  private async refreshLoopOnce(loopId: string): Promise<SandboxSpec> {
    const ro = this.readOnlyRoot(loopId);
    const work = this.workdir(loopId);
    await mkdir(ro, { recursive: true });
    await mkdir(join(work, '.matplotlib'), { recursive: true });
    await writeFile(join(work, '.matplotlib', 'matplotlibrc'), MATPLOTLIBRC, 'utf8');
    await linkReadOnly(work);

    // 清理异常中断遗留的悬空草稿链接
    for (const draftLinkName of ['记忆', '记忆草稿']) {
      const p = join(work, draftLinkName);
      const target = await linkTarget(p);
      if (target !== undefined && !existsSync(target)) await rm(p, { force: true });
    }

    await this.o.refreshMemoryIndex();
    await replaceDirSymlink(this.o.memoryDir, join(ro, RO.memory));
    await mkdir(this.o.snapshotsDir, { recursive: true });
    await replaceDirSymlink(this.o.snapshotsDir, join(ro, RO.snapshots));

    const project = await this.o.projectOf(loopId);
    await writeDir(join(ro, RO.learned), await this.learnedFiles(loopId, project));

    const [inherited, ownRecords] = await Promise.all([
      this.o.hub().inheritedRecords(loopId),
      this.o.hub().records(loopId),
    ]);
    const fullRecords = [...inherited, ...ownRecords];
    await writeDir(join(ro, RO.images), await this.imageFiles(loopId, fullRecords));
    await writeFile(join(ro, RO.self), this.render(fullRecords, '教学'), 'utf8');

    const globalInst = this.o.globalInstructionsOf();
    const projInst = await this.o.projectInstructionsOf(loopId);
    await writeFile(
      join(ro, RO.instructions),
      [
        '# 全局个人说明与本项目说明（与学习者当场说的话冲突时以当场为准）',
        '',
        '## 全局个人说明',
        globalInst !== '' ? globalInst : '（尚未设置）',
        '',
        '## 本项目说明',
        project === undefined
          ? '（当前讨论串尚未归入项目）'
          : projInst !== ''
            ? projInst
            : '（尚未设置）',
        '',
      ].join('\n'),
      'utf8',
    );

    await writeFile(join(ro, RO.threads), this.projectThreadsTable(project, loopId), 'utf8');

    const ids = await this.o.scopeOf(loopId);
    const materialPaths = await Promise.all(
      ids.map(async (id) => ({ id, path: await this.o.materials.bodyDir(id) })),
    );
    await this.writeMaterials(materialPaths, join(ro, RO.materials));

    const engDirs = (await this.o.engineeringDirsOf(loopId)).filter((d) => existsSync(d.path));
    await this.writeEngineeringDirs(engDirs, join(ro, RO.engineering));
    const secretFilesInEng = engDirs.flatMap((d) => collectSecretPathsInDir(d.path));

    await writeFile(join(ro, RO.guide), `${guideText(ro, ids.length, engDirs.length)}\n`, 'utf8');

    return {
      workdir: work,
      readOnly: [
        { name: '', path: ro },
        { name: RO.memory, path: this.o.memoryDir },
        { name: RO.snapshots, path: this.o.snapshotsDir },
        ...materialPaths.map(({ id, path }) => ({ name: `${RO.materials}/${id}`, path })),
        ...engDirs.map((d) => ({ name: `${RO.engineering}/${d.name}`, path: d.path })),
      ],
      network: false,
      denyRead: this.denyRead(false, secretFilesInEng),
    };
  }

  async transcriptText(loopId: string): Promise<string> {
    const [inherited, own] = await Promise.all([
      this.o.hub().inheritedRecords(loopId),
      this.o.hub().records(loopId),
    ]);
    return this.render([...inherited, ...own], '教学');
  }

  private render(records: NumberedRecord[], self: string): string {
    return renderTranscript(
      records.filter((r) => this.visible(r)),
      (id) => this.o.hub().labelOf(id),
      self,
    );
  }

  private projectThreadsTable(projectId: string | undefined, selfId: string): string {
    const all = this.o.hub().listSessions();
    const list = all
      .filter(
        (s) =>
          s.kind === 'loop' &&
          !this.o.deleted(s.sessionId) &&
          (projectId !== undefined
            ? (s.projectId ?? s.parent) === projectId
            : s.projectId === undefined && s.parent === undefined),
      )
      .sort((a, b) => (b.lastVisibleAt ?? b.openedAt).localeCompare(a.lastVisibleAt ?? a.openedAt));

    const header =
      projectId !== undefined
        ? `# 本项目讨论串全表（共 ${String(list.length)} 条）`
        : `# 未归属项目的随手快问串全表（共 ${String(list.length)} 条）`;
    const rows = list.map((s) => formatThreadSummaryLine(s, selfId));
    return [
      header,
      '',
      '需要读任意一条讨论串的局部双边原文时，调用 `read_slice(session, from_line, to_line)`。',
      '',
      ...(rows.length > 0 ? rows : ['（暂无讨论串）']),
      '',
    ].join('\n');
  }

  private async imageFiles(
    loopId: string,
    records: NumberedRecord[],
  ): Promise<{ name: string; text: Buffer }[]> {
    const files: { name: string; text: Buffer }[] = [];
    const sessions = new Set<string>([
      loopId,
      ...(await this.learnedLayout()).map((entry) => entry.l.loopId),
    ]);
    for (const r of records) {
      if (r.originSessionId !== undefined) sessions.add(r.originSessionId);
    }
    for (const sessionId of sessions) {
      const rows =
        sessionId === loopId
          ? records.filter((r) => r.originSessionId === undefined || r.originSessionId === loopId)
          : await this.o
              .hub()
              .records(sessionId)
              .catch(() => []);
      const images = new Map(
        rows.flatMap(({ record }) =>
          record.type === 'user_message'
            ? (record.images ?? []).map((image) => [image.id, image] as const)
            : [],
        ),
      );
      for (const image of images.values()) {
        try {
          const original = await this.o.hub().readImage(sessionId, image.id);
          files.push({ name: `${sessionId}/${messageImageFile(image)}`, text: original.data });
        } catch {
          // 缺图跳过，不阻断当轮执行
        }
      }
    }
    return files;
  }

  private async writeMaterials(
    materials: { id: string; path: string }[],
    dir: string,
  ): Promise<void> {
    const ids = materials.map(({ id }) => id);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, MATERIAL_INDEX),
      ids.length > 0
        ? `# 本项目可读资料\n\n正文在 只读/资料/<id>/（引用写 资料id/文件:行号）。\n\n${(await this.o.materialLines(ids)).join('\n')}\n`
        : '# 本项目可读资料\n\n当前暂无静态资料。\n',
      'utf8',
    );
    for (const { id, path } of materials) await symlink(path, join(dir, id), 'dir');
  }

  private async writeEngineeringDirs(dirs: BoundEngineeringDir[], root: string): Promise<void> {
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    const lines = dirs.map((d) => {
      const entries = topLevelEntries(d.path, 25);
      return `- \`只读/${RO.engineering}/${d.name}/\`（本机路径 \`${d.path}\`）顶层：${entries.join('、') || '（空目录）'}`;
    });
    await writeFile(
      join(root, MATERIAL_INDEX),
      dirs.length > 0
        ? `# 绑定的外部工程目录（严格只读）\n\nStudium 只读取核对原理图/网表/代码与 \`engineering-log.jsonl\`，绝不修改外部工程文件；需要试算请拷入工作区运行。\n\n${lines.join('\n')}\n`
        : '# 绑定的外部工程目录\n\n当前项目尚未绑定本机外部工程目录。\n',
      'utf8',
    );
    for (const d of dirs) await symlink(d.path, join(root, d.name), 'dir');
  }

  private async learnedLayout(): Promise<LearnedEntry[]> {
    const sessions = new Map(
      this.o
        .hub()
        .listSessions()
        .map((s) => [s.sessionId, s]),
    );
    const all = (await this.o.learned.all()).filter((l) => !this.o.deleted(l.loopId));
    const projects = await Promise.all(all.map((l) => this.o.projectOf(l.loopId)));
    const dirs = new Map<string | undefined, string>();
    const taken = new Set<string>();
    for (const p of projects) {
      if (dirs.has(p)) continue;
      let name = p === undefined ? '（未归项目）' : safeName(sessions.get(p)?.title ?? '') || p;
      if (taken.has(name) && p !== undefined) name = `${name}-${p.slice(-6)}`;
      taken.add(name);
      dirs.set(p, name);
    }
    return all
      .map((l, i) => {
        const project = projects[i];
        const title = safeName(l.title);
        return {
          l,
          project,
          dir: dirs.get(project) ?? '（未归项目）',
          base: title !== '' ? `${l.loopId}-${title}` : l.loopId,
          lastAt:
            sessions.get(l.loopId)?.lastVisibleAt ?? sessions.get(l.loopId)?.lastAt ?? l.openedAt,
        };
      })
      .sort((a, b) => a.l.openedAt.localeCompare(b.l.openedAt));
  }

  private async learnedFiles(
    exclude: string,
    project: string | undefined,
  ): Promise<{ name: string; text: string | Buffer }[]> {
    const entries = (await this.learnedLayout()).filter((e) => e.l.loopId !== exclude);
    const files: { name: string; text: string | Buffer }[] = [];
    for (const e of entries) {
      files.push({
        name: `${e.dir}/${e.base}.md`,
        text: await this.learningText(e),
      });
    }
    files.push({ name: '索引.md', text: this.indexText(entries, project) });
    const imports = project !== undefined ? await this.o.learned.imports(project) : [];
    files.push({ name: '外部导入.md', text: await this.importsText(imports) });
    for (const x of imports) {
      const text = await this.o.learned.importText(x);
      if (text !== undefined) files.push({ name: `外部导入/${x.id}.md`, text });
    }
    return files;
  }

  private indexText(entries: LearnedEntry[], project: string | undefined): string {
    const now = Date.now();
    const groups = new Map<string, LearnedEntry[]>();
    for (const e of entries) groups.set(e.dir, [...(groups.get(e.dir) ?? []), e]);
    const own = entries.find((e) => e.project === project && project !== undefined)?.dir;
    const order = [...groups.keys()].sort(
      (a, b) =>
        Number(a === own) - Number(b === own) ||
        (groups.get(a)?.at(-1)?.lastAt ?? '').localeCompare(groups.get(b)?.at(-1)?.lastAt ?? ''),
    );
    const lines = [
      '# 过往讨论串原文归档',
      '',
      `现在 ${localMinute(new Date().toISOString())}。也可直接用 \`read_slice(session, from_line, to_line)\` 按行读取双边切片。`,
    ];
    if (entries.length === 0) lines.push('', '（暂无）');
    for (const dir of order) {
      lines.push('', `## ${dir === own ? '本项目' : '其他项目'}：${dir}/`, '');
      for (const e of groups.get(dir) ?? []) {
        lines.push(
          `- ${e.dir}/${e.base}.md · 开始 ${localMinute(e.l.openedAt)} · 最后活动 ${localMinute(e.lastAt)}（${ago(now, e.lastAt)}）`,
        );
      }
    }
    return lines.join('\n');
  }

  private async learningText(e: LearnedEntry): Promise<string> {
    const l = e.l;
    const projectTitle =
      e.project === undefined
        ? '（未归项目）'
        : (this.o
            .hub()
            .listSessions()
            .find((s) => s.sessionId === e.project)?.title ?? e.project);
    const text = await this.transcriptText(l.loopId);
    return [
      `# 讨论串 ${l.loopId}「${l.title}」`,
      '',
      `- 项目：${projectTitle}`,
      `- 开始：${localMinute(l.openedAt)}；最后活动：${localMinute(e.lastAt)}`,
      '',
      `## 对话原文（引用写 ${l.loopId}:L行号）`,
      '',
      text !== '' ? text : '（暂无对话）',
    ].join('\n');
  }

  private async importsText(imports: Import[]): Promise<string> {
    if (imports.length === 0) return '# 外部导入\n\n（暂无）';
    const rows = await Promise.all(imports.map((x) => this.importRowText(x)));
    return [
      '# 外部导入（学习者在别处的笔记或 AI 对话，未验证）',
      '',
      '外部导入中仅学习者本人所写/所问属于他自己，第三方 AI 的回答未经核对。',
      '',
      ...rows,
    ].join('\n');
  }

  private async importRowText(x: Import): Promise<string> {
    const at = `${x.id}（${localMinute(x.at)}，${x.channel}）`;
    if (!('session' in x.ref)) {
      return `- ${at}：《${x.title ?? x.id}》→ 外部导入/${x.id}.md，原目录 只读/资料/${x.ref.material}/（未验证）`;
    }
    const { session, lines } = x.ref;
    const recs = await this.o
      .hub()
      .records(session)
      .catch((e: unknown) => {
        if (e instanceof NotFoundError) return [];
        throw e;
      });
    const said = recs
      .filter((r) => lines.includes(r.line) && r.record.type === 'user_message')
      .map((r) => (r.record.type === 'user_message' ? r.record.text : ''))
      .join(' / ');
    return `- ${at}：${session} 第 ${lines.join('、')} 行${said !== '' ? `（原话：${said}）` : ''}（未验证）`;
  }

  private visible(r: NumberedRecord): boolean {
    return !(r.record.type === 'thread_message' && this.o.deleted(r.record.from));
  }
}

export function formatThreadSummaryLine(s: SessionSummary, selfId?: string): string {
  const lineage =
    s.spawnedFrom !== undefined
      ? `｜拆自 ${s.spawnedFrom.sessionId}:L${String(s.spawnedFrom.line)}`
      : s.forkedFrom !== undefined
        ? `｜分叉自 ${s.forkedFrom.sessionId}:L${String(s.forkedFrom.line)}`
        : s.engLogOrigin !== undefined
          ? `｜源自工程 ${s.engLogOrigin.dirName}:L${String(s.engLogOrigin.line)}`
          : '';
  const route =
    s.latestRouteNote !== undefined && s.latestRouteNote !== ''
      ? `｜路标：${s.latestRouteNote}`
      : '';
  const selfTag = s.sessionId === selfId ? '（当前本串）' : '';
  return `- \`${s.sessionId}\`「${s.title}」${selfTag} · 最后活动 ${localMinute(s.lastVisibleAt ?? s.lastAt ?? s.openedAt)}${lineage}${route}`;
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return p;
    throw err;
  }
}

async function replaceDirSymlink(target: string, linkPath: string): Promise<void> {
  await rm(linkPath, { recursive: true, force: true });
  await symlink(target, linkPath, 'dir');
}

async function writeDir(
  dir: string,
  files: { name: string; text: string | Buffer }[],
): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const written = new Set<string>();
  for (const f of files) {
    if (written.has(f.name)) continue;
    written.add(f.name);
    await mkdir(dirname(join(dir, f.name)), { recursive: true });
    await writeFile(join(dir, f.name), f.text);
  }
}

async function linkReadOnly(workdir: string): Promise<void> {
  try {
    await lstat(join(workdir, '只读'));
  } catch (err) {
    if ((err as { code?: string }).code !== 'ENOENT') throw err;
    await symlink(join('..', '只读'), join(workdir, '只读'), 'dir');
  }
}

function safeName(s: string): string {
  return s
    .replace(/[/\\:*?"<>|\r\n\t]/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 40);
}

function ago(now: number, iso: string): string {
  const ms = now - Date.parse(iso);
  if (!(ms >= 0)) return '时间不明';
  const h = ms / 3_600_000;
  if (h < 1) return `${String(Math.max(1, Math.round(ms / 60_000)))} 分钟前`;
  if (h < 24) return `${String(Math.round(h))} 小时前`;
  return `${String(Math.floor(h / 24))} 天前`;
}
