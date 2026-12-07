// Studium 核心编排（深入 1–4 统一架构）：
// - 两层纯确定性容器（全局层 + 项目层）+ 单一通用学习讨论串（loop, page='linear'）+ 导入处理（import）；
// - 彻底移除主对话 AI 协调者、跨串唤醒与块页面工具；所有新串创建（平级直开 / 快问 / 拆新串 spawn / 热分叉 fork / 工程日志开串）100% 由界面确定性完成；
// - 新串首轮字节级冻结开场上下文，后续轮次仅在尾部追加增量水位线事实（turn_context），绝不回改历史前缀；
// - 自然冷却后台增量提炼常驻时序条件账本，严守外部工程日志归因三条红线。
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { formatCitation } from '../shared/citation.ts';
import type {
  AddEngineeringDirRequest,
  AddMaterialRequest,
  CreateThreadRequest,
  CreateThreadResponse,
  EngineeringDirView,
  LineageView,
  MaterialOwner,
  MaterialSource,
  ProjectHomeResponse,
  ProjectInstructionsResponse,
  ProjectMaterialsResponse,
  ProjectMaterialView,
  RecordsResponse,
  SessionSummary,
} from '../shared/protocol.ts';
import { isLinearLoop } from '../shared/quotes.ts';
import {
  type ConversationKind,
  type EngineeringLogOrigin,
  type InstructionsUpdated,
  type LineagePointer,
  type LogRecord,
  type MessageQuote,
  type NumberedRecord,
} from '../shared/records.ts';
import { projectIn } from '../shared/threads.ts';
import { localMinute } from '../shared/time.ts';
import {
  buildEngineeringDirViews,
  foldEngineeringDirs,
  readEngineeringLog,
  readEngineeringSourceExcerpt,
  topLevelEntries,
  validateEngineeringDirPath,
  type BoundEngineeringDir,
} from './engineering.ts';
import { GlobalInstructionsStore } from './global-instructions.ts';
import {
  NotFoundError,
  type Hub,
  type KindConfig,
  type PrefaceContext,
  type PrefaceResult,
  type TurnContextWatermarks,
} from './hub.ts';
import { MaterialError, Materials } from './knowledge/materials.ts';
import { Learned } from './learned.ts';
import { MemoryStore } from './memory/store.ts';
import { Tidier, type EngineeringRefCheck, type SessionLineKind } from './memory/tidy.ts';
import type { SandboxSpec, ToolResult, ToolSpec } from './model/port.ts';
import { describeSandbox, formatThreadSummaryLine, Sandboxes } from './sandbox.ts';
import type { Sources } from './sources.ts';
import { renderTranscript } from './transcript.ts';
import { Uploads } from './uploads.ts';

export class BadRequestError extends Error {}
export class ConflictError extends Error {}

const OLD_LOOP =
  '这条对话是旧版格式的历史记录，现为只读归档；要继续讨论，请从右上角拆新串或回项目主页新开一条讨论串。';
export const INSTRUCTIONS_LIMIT = 16000;
const IMPORT_TIMEOUT_MS = 60 * 60 * 1000;
const SIX_HOURS_MS = 6 * 3_600_000;

export interface StudiumOptions {
  prompts: { loop: string; import: string };
  memoryPrompt: string;
  materials: Materials;
  dataDir: string;
  sources: Sources;
  pinnedSessionIds?: () => ReadonlySet<string>;
}

interface AckedWatermarks {
  openingDelivered: boolean;
  globalInstructionsRev: number;
  projectInstructionsRev: number;
  assignedProjectNotified: string | undefined;
  childRouteWatermarks: Record<string, number>;
  engLogWatermarks: Record<string, number>;
}

export class Studium {
  private hubRef: Hub | undefined;
  private readonly instructionWrites = new Map<string, Promise<unknown>>();
  private readonly materialWrites = new Map<string, Promise<unknown>>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly stoppedImports = new Set<string>();

  readonly learned: Learned;
  readonly memory: MemoryStore;
  readonly globalInstructionsStore: GlobalInstructionsStore;
  readonly tidier: Tidier;
  private readonly sandboxes: Sandboxes;
  private readonly uploads: Uploads;

  constructor(private readonly o: StudiumOptions) {
    this.learned = new Learned({
      hub: () => this.hub,
      dir: o.dataDir,
      materials: o.materials,
      newId: (prefix) => this.newId(prefix),
      iso: () => this.iso(),
    });
    this.memory = new MemoryStore(join(o.dataDir, 'memory'));
    this.globalInstructionsStore = new GlobalInstructionsStore(o.dataDir);
    this.sandboxes = new Sandboxes({
      hub: () => this.hub,
      learned: this.learned,
      materials: o.materials,
      dataDir: o.dataDir,
      snapshotsDir: join(o.dataDir, 'snapshots'),
      scopeOf: (id) => this.scopeOf(id),
      materialLines: (ids) => this.materialLines(ids),
      globalInstructionsOf: () => this.globalInstructionsStore.view().text,
      projectInstructionsOf: async (id) => {
        const main = await this.projectOf(id);
        return main === undefined ? '' : (await this.instructions(main)).text;
      },
      engineeringDirsOf: async (id) => {
        const main = await this.projectOf(id);
        return main === undefined ? [] : this.boundEngineeringDirs(main);
      },
      memoryDir: this.memory.current,
      refreshMemoryIndex: () => this.memory.refreshIndex(),
      projectOf: (id) => this.projectOf(id),
      deleted: (id) => this.hub.isDeleted(id),
    });
    this.tidier = new Tidier({
      hub: () => this.hub,
      store: this.memory,
      prompt: o.memoryPrompt,
      systemPrompt: () => Promise.resolve(this.o.prompts.loop),
      tools: (loopId) => Promise.resolve(this.kind('loop').tools(loopId)),
      sandbox: (loopId) => this.sandboxes.forLoop(loopId),
      checkSessionLine: (session, line) => this.checkSessionLine(session, line),
      checkEngineeringRef: (loopId, dirName, line) =>
        this.checkEngineeringRef(loopId, dirName, line),
      newId: (prefix) => this.newId(prefix),
    });
    this.uploads = new Uploads({
      root: join(o.dataDir, 'projects'),
      newId: (prefix) => this.newId(prefix),
      iso: () => this.iso(),
      addMaterial: async (mainId, req) => (await this.newMaterial(mainId, req)).id,
      relabel: async (mainId, id, learned, owner) => {
        if ((await this.o.materials.source(id))?.status === '处理中') {
          throw new BadRequestError('这份还在处理，等它跑完再改判');
        }
        await this.o.materials.setLearned(id, learned);
        await this.setMaterialOwner(
          mainId,
          id,
          owner.kind,
          owner.kind === 'project' ? owner.projects : undefined,
          'learner',
        );
        try {
          await this.o.materials.retry(id);
        } catch (err) {
          if (err instanceof MaterialError) throw new BadRequestError(err.message);
          throw err;
        }
      },
      sourceNow: (id) => this.o.materials.source(id),
      importsNow: () => this.learned.imports(),
      withMaterialWrite: (id, operation) => this.withMaterialWrite(id, operation),
      importLearned: async (mainId, x) =>
        (await this.learned.importMaterial({ ...x, project: mainId })).id,
      removeImport: (id) => this.learned.removeImport(id),
      record: async (mainId, r) => {
        await this.hub.record(mainId, { type: 'upload_routed', at: this.iso(), ...r });
      },
      records: async (mainId) => (await this.hub.records(mainId)).map((r) => r.record),
    });
    o.materials.setImporter((id, files) => this.startImport(id, files));
  }

  private iso(): string {
    return new Date().toISOString();
  }

  private newId(prefix: string): string {
    return `${prefix}-${randomBytes(4).toString('hex')}`;
  }

  background(what: string, fn: () => Promise<unknown>): void {
    const p = fn()
      .catch((e: unknown) => {
        console.error(`${what}失败：`, e);
      })
      .finally(() => this.tasks.delete(p));
    this.tasks.add(p);
  }

  async settled(): Promise<void> {
    for (;;) {
      await Promise.all([...this.tasks]);
      await this.hub.idleAll();
      if (this.tasks.size === 0 && !this.hub.anyRunning()) return;
    }
  }

  attach(hub: Hub): void {
    this.hubRef = hub;
    this.globalInstructionsStore.onChange = (rev) => {
      hub.broadcast({ type: 'global_instructions', rev });
    };
  }

  private get hub(): Hub {
    if (!this.hubRef) throw new Error('Studium 还没接上 Hub');
    return this.hubRef;
  }

  async start(): Promise<void> {
    await this.globalInstructionsStore.init();
    await this.memory.init();
    this.tidier.startScheduler();
  }

  async stopTidying(): Promise<void> {
    await this.tidier.stop();
  }

  async closeMemory(): Promise<void> {
    await this.memory.close();
  }

  // ───────────── 会话种类配置 ─────────────

  kind = (kind: ConversationKind): KindConfig => ({
    systemPrompt: kind === 'import' ? this.o.prompts.import : this.o.prompts.loop,
    ...(kind === 'loop'
      ? {
          webSearch: true,
          timeline: true,
          systemPromptFor: () => Promise.resolve(this.o.prompts.loop),
          sandbox: (sessionId: string) => this.sandboxes.forLoop(sessionId),
          beforeTurn: (sessionId: string) => this.sandboxes.refreshLoop(sessionId),
          preface: (sessionId: string, inputLine: number, ctx: PrefaceContext) =>
            this.loopPreface(sessionId, inputLine, ctx),
        }
      : {}),
    ...(kind === 'import'
      ? {
          sandbox: (sessionId: string) => this.importSandbox(sessionId),
        }
      : {}),
    tools: (sessionId) => {
      switch (kind) {
        case 'main':
          // main 现为纯确定性项目容器账本，不再运行 AI 会话
          return [];
        case 'loop':
          return this.loopTools(sessionId);
        case 'import':
          return this.importTools(sessionId);
      }
    },
  });

  // ───────────── 开场冻结包与尾部增量水位线（深入 4） ─────────────

  private ackedWatermarks(records: readonly NumberedRecord[]): AckedWatermarks {
    const ackedLines = new Set(
      records.flatMap(({ record: r }) =>
        r.type === 'turn_context' && r.deliveredContext !== undefined ? [r.deliveredContext] : [],
      ),
    );
    let openingDelivered = false;
    let globalInstructionsRev = 0;
    let projectInstructionsRev = 0;
    let assignedProjectNotified: string | undefined;
    const childRouteWatermarks: Record<string, number> = {};
    const engLogWatermarks: Record<string, number> = {};

    for (const { line, record: r } of records) {
      if (r.type !== 'turn_context' || !ackedLines.has(line)) continue;
      if (r.openingDelivered === true || r.text.includes('# 开场底座')) openingDelivered = true;
      if (r.globalInstructionsRev !== undefined) {
        globalInstructionsRev = Math.max(globalInstructionsRev, r.globalInstructionsRev);
      }
      if (r.projectInstructionsRev !== undefined) {
        projectInstructionsRev = Math.max(projectInstructionsRev, r.projectInstructionsRev);
      }
      if (r.assignedProjectNotified !== undefined) {
        assignedProjectNotified = r.assignedProjectNotified;
      }
      if (r.childRouteWatermarks !== undefined) {
        for (const [cid, wl] of Object.entries(r.childRouteWatermarks)) {
          childRouteWatermarks[cid] = Math.max(childRouteWatermarks[cid] ?? 0, wl);
        }
      }
      if (r.engLogWatermarks !== undefined) {
        for (const [did, wl] of Object.entries(r.engLogWatermarks)) {
          engLogWatermarks[did] = Math.max(engLogWatermarks[did] ?? 0, wl);
        }
      }
    }
    return {
      openingDelivered,
      globalInstructionsRev,
      projectInstructionsRev,
      assignedProjectNotified,
      childRouteWatermarks,
      engLogWatermarks,
    };
  }

  /** 沿热分叉祖先链（`forkedFrom`）逐级折叠截至分叉点的已确认水位线（不跨会话混用物理行号）。 */
  private async lineageWatermarks(
    sessionId: string,
    upToLine: number,
    depth = 0,
  ): Promise<AckedWatermarks> {
    const empty: AckedWatermarks = {
      openingDelivered: false,
      globalInstructionsRev: 0,
      projectInstructionsRev: 0,
      assignedProjectNotified: undefined,
      childRouteWatermarks: {},
      engLogWatermarks: {},
    };
    if (depth >= 8) return empty;
    const recs = await this.hub.records(sessionId).catch(() => []);
    const opened = recs[0]?.record;
    const base =
      opened?.type === 'session_opened' && opened.forkedFrom !== undefined
        ? await this.lineageWatermarks(
            opened.forkedFrom.sessionId,
            opened.forkedFrom.line,
            depth + 1,
          )
        : empty;
    const own = this.ackedWatermarks(recs.filter((r) => r.line <= upToLine));
    return mergeWatermarks(base, own);
  }

  private async loopPreface(
    sessionId: string,
    inputLine: number,
    ctx: PrefaceContext,
  ): Promise<PrefaceResult> {
    const allRecords = await this.hub.records(sessionId);
    const records = allRecords.filter((r) => r.line < inputLine);
    // 已完成轮次的送达回执（deliveredContext）即便行号晚于生成中途排队的下一条 user_message，也已真实送达进模型上下文
    const ownAcked = this.ackedWatermarks(allRecords);
    const opened = await this.hub.opened(sessionId);
    const projectId = await this.projectOf(sessionId);

    // 若底层复用了母串续接凭据做无损热分叉（!ctx.freshConversation），继承母串截至分叉点的开场底座与水位线，不重发整套开场底座
    let acked = ownAcked;
    let hotForkFirstTurn = false;
    if (!ctx.freshConversation && !ownAcked.openingDelivered && opened.forkedFrom !== undefined) {
      const inheritedAcked = await this.lineageWatermarks(
        opened.forkedFrom.sessionId,
        opened.forkedFrom.line,
      );
      if (inheritedAcked.openingDelivered) {
        acked = inheritedAcked;
        hotForkFirstTurn = true;
      }
    }

    const globalView = this.globalInstructionsStore.view();
    const projectView = projectId !== undefined ? await this.instructions(projectId) : undefined;
    const childNow = await this.currentDirectChildRouteLines(sessionId);
    const engNow = projectId !== undefined ? await this.currentEngineeringLogState(projectId) : [];

    // 1. 新建底层模型会话（首轮开场、中段分叉重建、或切换模型服务）或尚未送达开场底座时：一次性组装冻结底座
    if (ctx.freshConversation || !acked.openingDelivered) {
      const sb = await this.sandboxes.forLoop(sessionId);
      const parts: string[] = [
        '# 开场底座（首轮冻结，后续说明变更或工程进展将在未来轮次尾部增量通知）',
        '',
        `## 持久说明`,
        `- 全局个人说明（v${String(globalView.rev)}）：\n${globalView.text || '（空）'}`,
        projectId !== undefined && projectView !== undefined
          ? `- 本项目「${await this.projectTitleOf(projectId)}」说明（L${String(projectView.rev)}）：\n${projectView.text || '（空）'}`
          : `- 项目归属：当前为未归项目的随手快问串（学习者可随时归入项目）。`,
        '',
        this.memory.ledgerText(),
        '',
        '## 工作区与资料工程入口',
        describeSandbox(sb),
      ];

      const scopeIds = await this.scopeOf(sessionId);
      if (scopeIds.length > 0) {
        parts.push(
          '',
          projectId !== undefined ? '### 本项目静态资料清单' : '### 学习者级共享资料清单',
          ...(await this.materialLines(scopeIds)),
        );
      }
      if (projectId !== undefined && engNow.length > 0) {
        parts.push('', '### 绑定的本机外部工程目录（只读）');
        for (const e of engNow) {
          const entries = topLevelEntries(e.dir.path, 20);
          parts.push(
            `- \`只读/工程/${e.dir.name}/\`（日志共 ${String(e.totalLines)} 行）顶层：${entries.join('、') || '（空）'}`,
          );
          for (const recent of e.entries.slice(-3)) {
            parts.push(
              `  - L${String(recent.line)} [${recent.kind}${recent.origin !== undefined ? ` · ${recent.origin}` : ''}${recent.basis !== undefined ? ` · ${recent.basis}` : ''}] ${recent.summary}`,
            );
          }
        }
      }

      parts.push('', this.projectThreadsSnapshot(projectId, sessionId));

      const originBlock = await this.buildOriginSlice(opened, projectId);
      if (originBlock !== '') parts.push('', originBlock);

      if (
        ctx.freshConversation &&
        !ctx.hasReconstructedHistory &&
        records.some((r) => r.record.type === 'user_message')
      ) {
        const recent = renderTranscript(records.slice(-40), (id) => this.hub.labelOf(id), '教学');
        if (recent !== '') {
          parts.push('', `## 本串此前对话记录（完整原文在 只读/本次对话.md）`, recent);
        }
      }

      const lastAt =
        projectId !== undefined ? this.lastProjectActivityAt(projectId, sessionId) : undefined;
      parts.push('', this.openingNow(lastAt));

      const meta: TurnContextWatermarks = {
        openingDelivered: true,
        globalInstructionsRev: globalView.rev,
        ...(projectView !== undefined ? { projectInstructionsRev: projectView.rev } : {}),
        ...(projectId !== undefined && opened.parent === undefined
          ? { assignedProjectNotified: projectId }
          : {}),
        ...(Object.keys(childNow.watermarks).length > 0
          ? { childRouteWatermarks: childNow.watermarks }
          : {}),
        ...(engNow.length > 0
          ? {
              engLogWatermarks: Object.fromEntries(engNow.map((e) => [e.dir.id, e.totalLines])),
            }
          : {}),
      };
      return { text: parts.join('\n'), meta };
    }

    // 2. 后续轮次（及复用母串续接凭据的热分叉首轮）：严禁重写前缀，仅在上下文尾部追加发生实质变化的增量事实
    const tailNotices: string[] = [];
    const nextMeta: TurnContextWatermarks = {};
    if (hotForkFirstTurn && opened.forkedFrom !== undefined) {
      tailNotices.push(
        `[本串自母串 \`${opened.forkedFrom.sessionId}\`:L${String(opened.forkedFrom.line)} 热分叉而来；本串后续发言自 \`${sessionId}\` 独立编号，此后与母串独立演进]`,
      );
      nextMeta.openingDelivered = true;
      nextMeta.globalInstructionsRev = acked.globalInstructionsRev;
      if (acked.projectInstructionsRev > 0) {
        nextMeta.projectInstructionsRev = acked.projectInstructionsRev;
      }
      if (acked.assignedProjectNotified !== undefined) {
        nextMeta.assignedProjectNotified = acked.assignedProjectNotified;
      }
      if (Object.keys(acked.engLogWatermarks).length > 0) {
        nextMeta.engLogWatermarks = { ...acked.engLogWatermarks };
      }
    }

    // 2a. 全局个人说明版本推进
    if (globalView.rev > acked.globalInstructionsRev) {
      tailNotices.push(
        `[全局个人说明已更新至 v${String(globalView.rev)}（与学习者当场要求冲突时以当场为准）]\n${globalView.text || '（已清空）'}`,
      );
      nextMeta.globalInstructionsRev = globalView.rev;
    }

    // 2b. 随手快问串事后归入项目（首次接入项目说明、资料与工程目录）
    if (
      opened.parent === undefined &&
      projectId !== undefined &&
      acked.assignedProjectNotified !== projectId &&
      projectView !== undefined
    ) {
      const scopeIds = await this.scopeOf(sessionId);
      const matSummary =
        scopeIds.length > 0 ? (await this.materialLines(scopeIds)).join('\n') : '（暂无资料）';
      tailNotices.push(
        [
          `[本讨论串已归入项目「${await this.projectTitleOf(projectId)}」（${projectId}）]`,
          `本项目说明（L${String(projectView.rev)}）：\n${projectView.text || '（空）'}`,
          `本项目可读资料：\n${matSummary}`,
          this.projectThreadsSnapshot(projectId, sessionId),
        ].join('\n\n'),
      );
      nextMeta.assignedProjectNotified = projectId;
      nextMeta.projectInstructionsRev = projectView.rev;
    } else if (projectView !== undefined && projectView.rev > acked.projectInstructionsRev) {
      // 2c. 常规项目说明修订推进
      tailNotices.push(
        `[本项目说明已更新至 L${String(projectView.rev)}（与学习者当场要求冲突时以当场为准）]\n${projectView.text || '（已清空）'}`,
      );
      nextMeta.projectInstructionsRev = projectView.rev;
    }

    // 2d. 直接子串（严格 1 跳）新增路标通知（投递自上次水位线以来的全部新增路标）
    const updatedChildWatermarks: Record<string, number> = {};
    for (const child of childNow.children) {
      const prevLine = acked.childRouteWatermarks[child.sessionId] ?? 0;
      const newNotes = child.notes.filter((n) => n.line > prevLine);
      if (newNotes.length > 0) {
        for (const n of newNotes) {
          tailNotices.push(
            `[直接子串路标进展 · \`${child.sessionId}\`「${child.title}」L${String(n.line)}] ${n.text}（需看细节可调 read_slice）`,
          );
        }
        const maxLine = newNotes.at(-1)?.line ?? prevLine;
        updatedChildWatermarks[child.sessionId] = maxLine;
      }
    }
    if (Object.keys(updatedChildWatermarks).length > 0) {
      nextMeta.childRouteWatermarks = {
        ...acked.childRouteWatermarks,
        ...updatedChildWatermarks,
      };
    }

    // 2e. 绑定外部工程日志新增行（附归因红线标签）
    const updatedEngWatermarks: Record<string, number> = {};
    for (const e of engNow) {
      const prevLine = acked.engLogWatermarks[e.dir.id] ?? 0;
      if (e.totalLines > prevLine) {
        const delta = e.entries.filter((row) => row.line > prevLine);
        if (delta.length > 0) {
          tailNotices.push(
            [
              `[外部工程日志新增 · ${e.dir.name}/engineering-log.jsonl L${String(prevLine + 1)}–L${String(e.totalLines)}（注意：agent_proposed_human_approved 不算独立推导，实测异常不直接改写掌握度）]`,
              ...delta.map(
                (row) =>
                  `- L${String(row.line)} [${row.kind}${row.origin !== undefined ? ` · origin=${row.origin}` : ''}${row.basis !== undefined ? ` · basis=${row.basis}` : ''}] ${row.summary}`,
              ),
            ].join('\n'),
          );
        }
        updatedEngWatermarks[e.dir.id] = e.totalLines;
      }
    }
    if (Object.keys(updatedEngWatermarks).length > 0) {
      nextMeta.engLogWatermarks = {
        ...acked.engLogWatermarks,
        ...updatedEngWatermarks,
      };
    }

    // 2f. 跨长时间重返（本串静置 >= 6 小时后回来继续，附间隔期间本项目活跃邻串摘要）
    const prevLearner = records.filter((r) => r.record.type === 'user_message').at(-1);
    if (prevLearner !== undefined) {
      const elapsed = Date.now() - Date.parse(prevLearner.record.at);
      if (elapsed >= SIX_HOURS_MS) {
        const neighborLines =
          projectId !== undefined
            ? this.hub
                .listSessions()
                .filter(
                  (s) =>
                    s.kind === 'loop' &&
                    s.sessionId !== sessionId &&
                    !this.hub.isDeleted(s.sessionId) &&
                    (s.projectId ?? s.parent) === projectId &&
                    (s.lastVisibleAt ?? s.lastAt ?? s.openedAt) > prevLearner.record.at,
                )
                .sort((a, b) =>
                  (b.lastVisibleAt ?? b.openedAt).localeCompare(a.lastVisibleAt ?? a.openedAt),
                )
                .slice(0, 6)
                .map((s) => formatThreadSummaryLine(s))
            : [];
        tailNotices.push(
          [
            `[时间间隔提示：距本串上次发言已过 ${gap(elapsed)}，常驻账本最新状态已在只读区 \`只读/记忆/账本.md\` 刷新]`,
            ...(neighborLines.length > 0
              ? ['间隔期间本项目其他讨论串动态：', ...neighborLines]
              : []),
          ].join('\n'),
        );
      }
    }

    const hasMeta = Object.keys(nextMeta).length > 0;
    return hasMeta ? { text: tailNotices.join('\n\n'), meta: nextMeta } : tailNotices.join('\n\n');
  }

  /** 拆新串（spawn）或从外部工程日志一键开串时，首轮直附的精确上下文切片。 */
  private async buildOriginSlice(
    opened: Awaited<ReturnType<Hub['opened']>>,
    projectId: string | undefined,
  ): Promise<string> {
    if (opened.spawnedFrom !== undefined) {
      const { sessionId: srcId, line: srcLine, excerpt } = opened.spawnedFrom;
      const srcSummary = this.hub.listSessions().find((s) => s.sessionId === srcId);
      const srcRecords = await this.hub.records(srcId).catch(() => []);
      const routeNotes = srcRecords.flatMap(({ line, record }) =>
        record.type === 'route_note' ? [`- L${String(line)}: ${record.text}`] : [],
      );
      // 按可见对话消息取窗口（拆出点及之前最多 4 条发言 + 之后最多 2 条发言），避免中间大量 model_raw/工具行挤掉双边问答
      const dialogue = srcRecords.filter(
        (r) =>
          r.record.type === 'user_message' ||
          r.record.type === 'assistant_message' ||
          r.record.type === 'message_edited' ||
          r.record.type === 'program_fact',
      );
      const beforePart = dialogue.filter((r) => r.line <= srcLine).slice(-4);
      const afterPart = dialogue.filter((r) => r.line > srcLine).slice(0, 2);
      const picked = [...beforePart, ...afterPart];
      const fromLine = picked[0]?.line ?? Math.max(1, srcLine);
      const toLine = picked.at(-1)?.line ?? srcLine;
      const slice = renderTranscript(picked, (id) => this.hub.labelOf(id), '教学');
      return [
        `## 拆新串来源（拆自母串 \`${srcId}\`「${srcSummary?.title ?? srcId}」L${String(srcLine)}）`,
        ...(excerpt !== undefined && excerpt !== ''
          ? [`学习者拆出时选中的片段：「${excerpt}」`]
          : []),
        ...(routeNotes.length > 0 ? ['母串路线路标：', ...routeNotes.slice(-5)] : []),
        `母串拆出点附近双边切片（${srcId}:L${String(fromLine)}–L${String(toLine)}；更多上下文可调 read_slice）：`,
        slice || '（无对话切片）',
      ].join('\n');
    }

    if (opened.engLogOrigin !== undefined && projectId !== undefined) {
      const { dirId, dirName, line } = opened.engLogOrigin;
      const dirs = await this.boundEngineeringDirs(projectId);
      const dir = dirs.find((d) => d.id === dirId || d.name === dirName);
      if (dir !== undefined) {
        const { entries } = await readEngineeringLog(dir);
        const hit = entries.find((e) => e.line === line);
        if (hit !== undefined) {
          const excerpt = await readEngineeringSourceExcerpt(dir.path, hit.raw);
          return [
            `## 外部工程日志开串来源（\`${dir.name}/engineering-log.jsonl\` 第 ${String(line)} 行）`,
            `- 类型：\`${hit.kind}\`｜领域：\`${hit.domain}\`｜时间：${hit.ts}`,
            ...(hit.origin !== undefined ? [`- 方案归因（origin）：\`${hit.origin}\``] : []),
            ...(hit.basis !== undefined ? [`- 事实依据（basis）：\`${hit.basis}\``] : []),
            `- 原始记录：\`${JSON.stringify(hit.raw)}\``,
            ...(excerpt !== undefined ? [excerpt] : []),
            `（工程目录全量文件已只读挂载在 \`只读/工程/${dir.name}/\`）`,
          ].join('\n');
        }
      }
    }
    return '';
  }

  /** 首轮直附的置顶 + 近 12 条讨论串目录快照（防百串膨胀）。 */
  private projectThreadsSnapshot(projectId: string | undefined, selfId: string): string {
    const pinned = this.o.pinnedSessionIds?.() ?? new Set<string>();
    const all = this.hub
      .listSessions()
      .filter(
        (s) =>
          s.kind === 'loop' &&
          s.sessionId !== selfId &&
          !this.hub.isDeleted(s.sessionId) &&
          (projectId !== undefined
            ? (s.projectId ?? s.parent) === projectId
            : s.projectId === undefined && s.parent === undefined),
      )
      .sort((a, b) => (b.lastVisibleAt ?? b.openedAt).localeCompare(a.lastVisibleAt ?? a.openedAt));

    const pinnedItems = all.filter((s) => pinned.has(s.sessionId));
    const recentItems = all.filter((s) => !pinned.has(s.sessionId)).slice(0, 12);
    const shown = [...pinnedItems, ...recentItems];
    const title =
      projectId !== undefined
        ? `## 本项目近期讨论串目录（置顶 + 近 12 条，共 ${String(all.length)} 条）`
        : `## 其他未归项目快问串（近 12 条，共 ${String(all.length)} 条）`;
    return [
      title,
      ...(shown.length > 0
        ? shown.map((s) => formatThreadSummaryLine(s, selfId))
        : ['（暂无其他讨论串）']),
      ...(all.length > shown.length
        ? [`（其余 ${String(all.length - shown.length)} 条见 \`只读/本项目讨论串全表.md\`）`]
        : []),
    ].join('\n');
  }

  private async currentDirectChildRouteLines(parentId: string): Promise<{
    watermarks: Record<string, number>;
    children: { sessionId: string; title: string; notes: { line: number; text: string }[] }[];
  }> {
    const childList = this.hub
      .listSessions()
      .filter(
        (s) =>
          s.kind === 'loop' &&
          !this.hub.isDeleted(s.sessionId) &&
          (s.spawnedFrom?.sessionId === parentId || s.forkedFrom?.sessionId === parentId),
      );
    const watermarks: Record<string, number> = {};
    const children: {
      sessionId: string;
      title: string;
      notes: { line: number; text: string }[];
    }[] = [];
    for (const c of childList) {
      const recs = await this.hub.records(c.sessionId).catch(() => []);
      const notes = recs.flatMap(({ line, record }) =>
        record.type === 'route_note' ? [{ line, text: record.text }] : [],
      );
      const last = notes.at(-1);
      if (last !== undefined) {
        watermarks[c.sessionId] = last.line;
        children.push({ sessionId: c.sessionId, title: c.title, notes });
      }
    }
    return { watermarks, children };
  }

  private async currentEngineeringLogState(projectId: string) {
    const dirs = await this.boundEngineeringDirs(projectId);
    return Promise.all(
      dirs.map(async (dir) => ({
        dir,
        ...(await readEngineeringLog(dir)),
      })),
    );
  }

  // ───────────── 通用学习讨论串工具（深入 4：零会话创建工具） ─────────────

  private loopTools(loopId: string): ToolSpec[] {
    return [
      this.readSliceTool(),
      this.routeNoteTool(loopId),
      this.updateInstructionsTool(loopId),
      this.threadTitleTool(loopId),
      ...this.readTools(loopId),
    ];
  }

  /** 一跳读取任意过往讨论串的双边原文切片（保留冻结图快照路径与热分叉母串坐标）。 */
  private readSliceTool(): ToolSpec {
    return {
      name: 'read_slice',
      description:
        '按会话 id 与起止行号一跳读取任意讨论串的双边对话切片（一次最多跨 600 物理行，自动滤除底层原始消息，只返回学习者原话、教学回复及冻结定量图快照路径）。看到常驻账本出处或讨论串路标需要核对当年具体语境时调用。',
      input: {
        session: z.string().describe('目标讨论串的会话 id'),
        from_line: z.number().int().min(1).optional().describe('起始行号（默认 1）'),
        to_line: z.number().int().min(1).optional().describe('结束行号（默认起始行往后 300 行）'),
      },
      run: async (a) => {
        const targetId = (a.session as string).trim();
        if (this.hub.isDeleted(targetId)) return err(`讨论串 ${targetId} 已删除`);
        let recs: NumberedRecord[];
        try {
          recs = await this.hub.records(targetId);
        } catch (e) {
          if (e instanceof NotFoundError) return err(`找不到讨论串：${targetId}`);
          throw e;
        }
        const from = Math.max(1, (a.from_line as number | undefined) ?? 1);
        const rawTo = (a.to_line as number | undefined) ?? from + 299;
        const to = Math.min(Math.max(from, rawTo), from + 599);
        const slice = recs.filter(
          (r) =>
            r.line >= from &&
            r.line <= to &&
            (r.record.type !== 'thread_message' || !this.hub.isDeleted(r.record.from)),
        );
        const kind = this.hub.listSessions().find((s) => s.sessionId === targetId)?.kind;
        const rendered = renderTranscript(
          slice,
          (id) => this.hub.labelOf(id),
          kind === 'main' ? '主对话' : '教学',
        );
        const firstRow = recs[0]?.record;
        const forkHeader =
          from === 1 && firstRow?.type === 'session_opened' && firstRow.forkedFrom !== undefined
            ? `（注：本串自母串 ${firstRow.forkedFrom.sessionId}:L${String(firstRow.forkedFrom.line)} 热分叉而来；分叉前前缀位于母串 ${firstRow.forkedFrom.sessionId} L1–L${String(firstRow.forkedFrom.line)}）\n`
            : '';
        return ok(
          `[${targetId} · L${String(from)}–L${String(Math.min(to, recs.length))} / 全串共 ${String(recs.length)} 行]\n${forkHeader}${rendered || '（该行段无可见对话发言）'}`,
        );
      },
    };
  }

  /** 本串私有的稀疏路线路标草稿（不写掌握度打分，不做长篇总结）。 */
  private routeNoteTool(loopId: string): ToolSpec {
    return {
      name: 'route_note',
      description:
        '在本串记一条稀疏、中性的路线路标草稿（仅在发生大事件时记：确立或转向路线目标、走通一个大步子节点、记下跳步欠账；一轮常规问答不要调）。不写掌握度评语或散文总结。',
      input: {
        text: z
          .string()
          .describe(
            '一句紧凑路标（不超过 120 字），如“目标转入推算反激变压器漏感尖峰；暂跳磁芯损耗”',
          ),
        ref_line: z.number().int().positive().optional().describe('关联的本串正本行号（可选）'),
      },
      run: async (a) => {
        const text = (a.text as string).trim();
        if (text === '') return err('text 不能为空');
        if (text.length > 140) return err('路标请控制在 140 字以内，保持极简中性');
        const refLine = a.ref_line as number | undefined;
        await this.hub.record(loopId, {
          type: 'route_note',
          at: this.iso(),
          text,
          ...(refLine !== undefined ? { refLine } : {}),
        });
        return ok('已记下路线路标。');
      },
    };
  }

  /** 更新全局或项目持久说明（仅限学习者明确口头交代长期规则时调用，界面回显并可一键撤销）。 */
  private updateInstructionsTool(loopId: string): ToolSpec {
    return {
      name: 'update_instructions',
      description:
        '仅当学习者在本串明确要求记住某条长期偏好、环境条件或项目规则（如“以后默认用 Python 验证”“这个项目输出电压上限改 800V”）时调用：在现有说明全文基础上增删改后写回。严禁把模型单方面推测写进说明。界面会显眼回显变更供学习者一键撤销。',
      input: {
        scope: z
          .enum(['global', 'project'])
          .describe('global = 全局个人说明（跨所有项目生效）；project = 仅本项目说明'),
        text: z.string().describe('修改后的完整说明全文（保留原有未变条款）'),
        learner_line: z
          .number()
          .int()
          .positive()
          .describe('学习者在本串明确提出该长期要求的那一行行号'),
      },
      run: async (a) => {
        const scope = a.scope as 'global' | 'project';
        const newText = (a.text as string).trim();
        const learnerLine = a.learner_line as number;
        const recs = await this.hub.records(loopId);
        const srcRow = recs.find((r) => r.line === learnerLine)?.record;
        if (
          srcRow?.type !== 'user_message' &&
          !(srcRow?.type === 'message_edited' && srcRow.by === 'learner')
        ) {
          return err(`第 ${String(learnerLine)} 行不是本串里学习者本人的发言`);
        }
        try {
          if (scope === 'global') {
            const { view, prevText, changed } = await this.globalInstructionsStore.set(newText, {
              by: 'loop',
              fromSession: loopId,
              forLine: learnerLine,
              badRequest: (m) => new BadRequestError(m),
              conflict: (m) => new ConflictError(m),
            });
            if (!changed) return await ok('内容与当前全局个人说明一致，无需改动。');
            await this.hub.record(loopId, {
              type: 'instructions_updated',
              at: this.iso(),
              scope: 'global',
              rev: view.rev,
              prevText,
              text: view.text,
              learnerLine,
            });
            return await ok(`已更新全局个人说明（v${String(view.rev)}）。`);
          }
          const projectId = await this.projectOf(loopId);
          if (projectId === undefined) {
            return await err(
              '当前讨论串尚未归入任何项目，不能改项目说明；若是跨项目个人规则请用 scope="global"',
            );
          }
          const prevView = await this.instructions(projectId);
          const updated = await this.setInstructions(
            projectId,
            newText,
            'loop',
            learnerLine,
            prevView.rev,
            loopId,
          );
          if (updated.text === prevView.text)
            return await ok('内容与当前本项目说明一致，无需改动。');
          await this.hub.record(loopId, {
            type: 'instructions_updated',
            at: this.iso(),
            scope: 'project',
            projectId,
            rev: updated.rev,
            prevText: prevView.text,
            text: updated.text,
            learnerLine,
          });
          return await ok(`已更新本项目说明（L${String(updated.rev)}）。`);
        } catch (e) {
          if (e instanceof BadRequestError || e instanceof ConflictError) return err(e.message);
          throw e;
        }
      },
    };
  }

  private threadTitleTool(sessionId: string): ToolSpec {
    return {
      name: 'set_title',
      description:
        '给本讨论串起或更新简短标题（几个字、动词开头，方便学习者在列表里一眼认出这里在做什么；讨论重心转向时再改，不用向学习者播报）。',
      input: { title: z.string().describe('简短标题（不超过 30 字）') },
      run: (a) => this.setTitle(sessionId, a.title as string),
    };
  }

  private async setTitle(sessionId: string, raw: string): Promise<ToolResult> {
    const title = raw.trim();
    if (title === '') return err('标题不能为空');
    if (title.length > 30) return err('标题最多 30 个字');
    await this.hub.record(sessionId, { type: 'thread_title', at: this.iso(), title });
    return ok('标题已更新。');
  }

  // ───────────── 确定性项目主页、新串创建、归入项目与说明撤销 ─────────────

  async createProject(title?: string): Promise<string> {
    const n = this.hub.listSessions().filter((s) => s.kind === 'main').length + 1;
    const t = title?.trim() ? title.trim() : `项目 ${String(n)}`;
    return (await this.hub.createSession('main', { title: t })).sessionId;
  }

  async listProjects(): Promise<{ mainSessionId: string; title: string }[]> {
    const out: { mainSessionId: string; title: string }[] = [];
    for (const m of this.hub.listSessions().filter((s) => s.kind === 'main')) {
      const recs = (await this.hub.records(m.sessionId)).map((r) => r.record);
      const title = recs.filter((r) => r.type === 'project_title').at(-1);
      const opened = recs[0];
      out.push({
        mainSessionId: m.sessionId,
        title:
          title?.type === 'project_title'
            ? title.title
            : opened?.type === 'session_opened'
              ? opened.title
              : m.title,
      });
    }
    return out;
  }

  async projectHome(mainId: string): Promise<ProjectHomeResponse> {
    const recs = await this.requireProject(mainId);
    const title = await this.projectTitleOf(mainId);
    const [instructions, mats, dirs] = await Promise.all([
      this.instructions(mainId),
      this.materials(mainId),
      this.engineeringDirs(mainId),
    ]);
    const hasLegacyMainChat = recs.some(
      (r) => r.type === 'user_message' || r.type === 'assistant_message',
    );
    return {
      projectId: mainId,
      title,
      instructions,
      globalInstructions: this.globalInstructionsStore.view(),
      materialCount: mats.materials.length,
      engineeringDirs: dirs,
      hasLegacyMainChat,
    };
  }

  globalInstructions(): ProjectInstructionsResponse {
    return this.globalInstructionsStore.view();
  }

  async setGlobalInstructions(
    text: string,
    expectedRev?: number,
  ): Promise<ProjectInstructionsResponse> {
    const { view } = await this.globalInstructionsStore.set(text, {
      by: 'learner',
      ...(expectedRev !== undefined ? { expectedRev } : {}),
      badRequest: (m) => new BadRequestError(m),
      conflict: (m) => new ConflictError(m),
    });
    return view;
  }

  /** 界面一键撤销讨论串内模型对持久说明的修改（若此后再有新修改，拒绝盲目覆盖）。 */
  async undoInstructions(
    sessionId: string,
    line: number,
  ): Promise<{ scope: 'global' | 'project'; instructions: ProjectInstructionsResponse }> {
    const recs = await this.hub.records(sessionId);
    const target = recs.find((r) => r.line === line)?.record;
    if (target?.type !== 'instructions_updated' || target.undone === true) {
      throw new BadRequestError('找不到这条可撤销的说明变更记录');
    }
    const alreadyUndone = recs.some(
      ({ record: r }) =>
        r.type === 'instructions_updated' && r.undone === true && r.undoneLine === line,
    );
    if (alreadyUndone) {
      throw new BadRequestError('这条说明变更已经撤销过了');
    }
    if (target.scope === 'global') {
      const curView = this.globalInstructionsStore.view();
      if (curView.text !== target.text) {
        throw new ConflictError(
          '这之后全局个人说明又被修改过，为避免覆盖新内容，请前往长期说明页手动核对修改',
        );
      }
      const view = await this.setGlobalInstructions(target.prevText, curView.rev);
      await this.hub.record(sessionId, {
        type: 'instructions_updated',
        at: this.iso(),
        scope: 'global',
        rev: view.rev,
        prevText: curView.text,
        text: view.text,
        learnerLine: target.learnerLine,
        undone: true,
        undoneLine: line,
      } satisfies InstructionsUpdated);
      return { scope: 'global', instructions: view };
    }
    const projectId = target.projectId ?? (await this.projectOf(sessionId));
    if (projectId === undefined) throw new BadRequestError('找不到所属项目');
    const curView = await this.instructions(projectId);
    if (curView.text !== target.text) {
      throw new ConflictError(
        '这之后本项目说明又被修改过，为避免覆盖新内容，请前往长期说明页手动核对修改',
      );
    }
    const view = await this.setInstructions(
      projectId,
      target.prevText,
      'learner',
      undefined,
      curView.rev,
    );
    await this.hub.record(sessionId, {
      type: 'instructions_updated',
      at: this.iso(),
      scope: 'project',
      projectId,
      rev: view.rev,
      prevText: curView.text,
      text: view.text,
      learnerLine: target.learnerLine,
      undone: true,
      undoneLine: line,
    } satisfies InstructionsUpdated);
    return { scope: 'project', instructions: view };
  }

  /** 显式绑定本机外部工程目录（只读）。 */
  async addEngineeringDir(
    mainId: string,
    req: Partial<AddEngineeringDirRequest>,
  ): Promise<EngineeringDirView[]> {
    const recs = await this.requireProject(mainId);
    if (typeof req.path !== 'string') throw new BadRequestError('请提供工程目录路径 path');
    const abs = await validateEngineeringDirPath(
      req.path,
      this.sandboxes.localScope(),
      (m) => new BadRequestError(m),
    );
    const existing = foldEngineeringDirs(recs);
    if (existing.some((d) => d.path === abs)) {
      return buildEngineeringDirViews(existing);
    }
    const rawName =
      typeof req.name === 'string' && req.name.trim() !== '' ? req.name.trim() : basename(abs);
    let safe = rawName.replace(/[/\\:*?"<>|\r\n\t]/g, '-').slice(0, 40);
    if (safe === '' || safe === '.' || safe === '..' || safe === '目录.md') safe = 'eng';
    const takenNames = new Set(existing.map((d) => d.name));
    if (takenNames.has(safe)) safe = `${safe}-${randomBytes(2).toString('hex')}`;
    const id = this.newId('eng');
    await this.hub.record(mainId, {
      type: 'project_engineering_dir',
      at: this.iso(),
      op: 'add',
      id,
      name: safe,
      path: abs,
    });
    return this.engineeringDirs(mainId);
  }

  async removeEngineeringDir(mainId: string, dirId: string): Promise<EngineeringDirView[]> {
    const recs = await this.requireProject(mainId);
    const target = foldEngineeringDirs(recs).find((d) => d.id === dirId);
    if (target === undefined) throw new NotFoundError('没有这个绑定工程目录');
    await this.hub.record(mainId, {
      type: 'project_engineering_dir',
      at: this.iso(),
      op: 'remove',
      id: target.id,
      name: target.name,
      path: target.path,
    });
    return this.engineeringDirs(mainId);
  }

  async engineeringDirs(mainId: string): Promise<EngineeringDirView[]> {
    const recs = await this.requireProject(mainId);
    return buildEngineeringDirViews(foldEngineeringDirs(recs));
  }

  private async boundEngineeringDirs(mainId: string): Promise<BoundEngineeringDir[]> {
    const recs = await this.requireProject(mainId);
    return foldEngineeringDirs(recs);
  }

  /**
   * 100% 界面确定性创建一条新的通用学习讨论串（`kind: 'loop'`, `page: 'linear'`）：
   * 支持项目内平级直开、不归项目的随手快问、从已有串某行拆新串（spawn）、热分叉（fork）、或从工程日志一键开串。
   */
  async createThread(req: CreateThreadRequest): Promise<CreateThreadResponse> {
    if (req.spawnedFrom !== undefined && req.forkedFrom !== undefined) {
      throw new BadRequestError('不能同时指定 spawnedFrom 与 forkedFrom');
    }
    let projectId =
      req.projectId !== undefined && req.projectId.trim() !== '' ? req.projectId.trim() : undefined;
    if (projectId !== undefined) await this.requireProject(projectId);

    let spawnedFrom: LineagePointer | undefined;
    if (req.spawnedFrom !== undefined) {
      const src = await this.requireLineageTarget(req.spawnedFrom);
      spawnedFrom = src.pointer;
      projectId ??= src.projectId;
    }

    let forkedFrom: LineagePointer | undefined;
    if (req.forkedFrom !== undefined) {
      const src = await this.requireLineageTarget(req.forkedFrom);
      forkedFrom = src.pointer;
      projectId ??= src.projectId;
    }

    let engLogOrigin: EngineeringLogOrigin | undefined;
    if (req.engLogOrigin !== undefined) {
      if (projectId === undefined) {
        throw new BadRequestError('从外部工程日志开串需要指定所属项目');
      }
      const dirs = await this.boundEngineeringDirs(projectId);
      const dir = dirs.find((d) => d.id === req.engLogOrigin?.dirId);
      if (dir === undefined) throw new BadRequestError('该项目未绑定这个外部工程目录');
      if (!Number.isInteger(req.engLogOrigin.line) || req.engLogOrigin.line < 1) {
        throw new BadRequestError('工程日志行号须为正整数');
      }
      engLogOrigin = {
        dirId: dir.id,
        dirName: dir.name,
        line: req.engLogOrigin.line,
      };
    }

    const initialTitle = this.deriveInitialThreadTitle(req, spawnedFrom, forkedFrom, engLogOrigin);
    const created = await this.hub.createSession('loop', {
      title: initialTitle,
      ...(projectId !== undefined ? { parent: projectId } : {}),
      page: 'linear',
      ...(spawnedFrom !== undefined ? { spawnedFrom } : {}),
      ...(forkedFrom !== undefined ? { forkedFrom } : {}),
      ...(engLogOrigin !== undefined ? { engLogOrigin } : {}),
    });

    const hasText = typeof req.text === 'string' && req.text.trim() !== '';
    const hasImages = Array.isArray(req.images) && req.images.length > 0;
    if (hasText || hasImages) {
      await this.learnerSays(created.sessionId, req.text ?? '', req.quotes, req.images);
    }

    const latest =
      this.hub.listSessions().find((s) => s.sessionId === created.sessionId) ?? created;
    return { session: latest };
  }

  private async requireLineageTarget(
    raw: LineagePointer,
  ): Promise<{ pointer: LineagePointer; projectId: string | undefined }> {
    const sid = raw.sessionId.trim();
    if (this.hub.isDeleted(sid)) throw new NotFoundError('来源讨论串已删除');
    const [inherited, recs] = await Promise.all([
      this.hub.inheritedRecords(sid),
      this.hub.records(sid),
    ]);
    const maxLine = recs.at(-1)?.line ?? 1;
    if (
      !Number.isInteger(raw.line) ||
      raw.line < 1 ||
      raw.line > Math.max(maxLine, inherited.length)
    ) {
      throw new BadRequestError(`来源行号不合法：${sid}:L${String(raw.line)}`);
    }
    const excerpt =
      typeof raw.excerpt === 'string' && raw.excerpt.trim() !== ''
        ? raw.excerpt.trim().slice(0, 600)
        : undefined;
    const projectId = await this.projectOf(sid);
    return {
      pointer: { sessionId: sid, line: raw.line, ...(excerpt !== undefined ? { excerpt } : {}) },
      projectId,
    };
  }

  private deriveInitialThreadTitle(
    req: CreateThreadRequest,
    spawnedFrom: LineagePointer | undefined,
    forkedFrom: LineagePointer | undefined,
    engLogOrigin: EngineeringLogOrigin | undefined,
  ): string {
    if (typeof req.title === 'string' && req.title.trim() !== '') {
      return req.title.trim().slice(0, 30);
    }
    if (typeof req.text === 'string' && req.text.trim() !== '') {
      const firstLine = req.text.trim().split('\n')[0]?.trim() ?? '';
      if (firstLine !== '') {
        return firstLine.length > 22 ? `${firstLine.slice(0, 22)}…` : firstLine;
      }
    }
    if (forkedFrom !== undefined) {
      const parentTitle =
        this.hub.listSessions().find((s) => s.sessionId === forkedFrom.sessionId)?.title ??
        '原讨论';
      return `分叉 · ${parentTitle}`.slice(0, 30);
    }
    if (spawnedFrom !== undefined) {
      if (spawnedFrom.excerpt !== undefined) {
        return spawnedFrom.excerpt.replace(/\s+/g, ' ').slice(0, 22);
      }
      const parentTitle =
        this.hub.listSessions().find((s) => s.sessionId === spawnedFrom.sessionId)?.title ??
        '原讨论';
      return `拆自 · ${parentTitle}`.slice(0, 30);
    }
    if (engLogOrigin !== undefined) {
      return `${engLogOrigin.dirName} L${String(engLogOrigin.line)}`.slice(0, 30);
    }
    return '新讨论串';
  }

  /** 将未归属项目的随手快问串归入指定项目（原 sessionId 与行号不变）。 */
  async assignThread(sessionId: string, projectId: string): Promise<SessionSummary> {
    await this.requireProject(projectId);
    if (this.hub.isDeleted(sessionId)) throw new NotFoundError('这个讨论串已经删除');
    const opened = await this.hub.opened(sessionId);
    if (opened.kind !== 'loop') throw new BadRequestError('只能将学习讨论串归入项目');
    const existing = await this.projectOf(sessionId);
    if (existing !== undefined && existing !== projectId) {
      throw new BadRequestError('该讨论串已有归属项目，无需重复迁移');
    }
    if (existing !== projectId) {
      await this.hub.record(sessionId, {
        type: 'thread_assigned',
        at: this.iso(),
        projectId,
      });
    }
    const updated = this.hub.listSessions().find((s) => s.sessionId === sessionId);
    if (updated === undefined) throw new NotFoundError('找不到讨论串');
    return updated;
  }

  /** 读取会话记录（含热分叉继承前缀与派生来源视图）。 */
  async recordsView(sessionId: string, from = 1): Promise<RecordsResponse> {
    const [opened, allRecords] = await Promise.all([
      this.hub.opened(sessionId),
      this.hub.records(sessionId),
    ]);
    const records = allRecords.filter((r) => r.line >= from);
    const inherited = from === 1 ? await this.hub.inheritedRecords(sessionId) : [];
    let lineage: LineageView | undefined;
    const ptr = opened.forkedFrom ?? opened.spawnedFrom;
    if (ptr !== undefined) {
      const parentTitle =
        this.hub.listSessions().find((s) => s.sessionId === ptr.sessionId)?.title ?? ptr.sessionId;
      lineage = {
        kind: opened.forkedFrom !== undefined ? 'fork' : 'spawn',
        parentSessionId: ptr.sessionId,
        parentTitle,
        line: ptr.line,
        ...(ptr.excerpt !== undefined ? { excerpt: ptr.excerpt } : {}),
      };
    }
    return {
      records,
      ...(inherited.length > 0 ? { inherited } : {}),
      ...(lineage !== undefined ? { lineage } : {}),
      running: this.hub.isRunning(sessionId),
    };
  }

  // ───────────── 导入会话（保留兼容静态资料 PDF/非纯文本处理） ─────────────

  private async importMaterialOf(sessionId: string): Promise<MaterialSource> {
    const src = await this.o.materials.ofImportSession(sessionId);
    if (src === undefined) throw new Error(`导入会话 ${sessionId} 找不到它处理的资料`);
    return src;
  }

  private async importSandbox(sessionId: string): Promise<SandboxSpec> {
    return this.sandboxes.forImport((await this.importMaterialOf(sessionId)).id);
  }

  private async startImport(id: string, files: string[]): Promise<void> {
    const src = await this.o.materials.source(id);
    if (src === undefined) return;
    const parent = src.importedFrom;
    const s = await this.hub.createSession('import', {
      title: `导入：${src.title}`,
      ...(parent !== undefined ? { parent } : {}),
    });
    await this.o.materials.addProcessedBy(id, s.sessionId);
    const body = await this.o.materials.bodyDir(id);
    const original = await this.o.materials.originalDir(id);
    this.background('导入会话', async () => {
      const { done } = await this.hub.send(s.sessionId, {
        role: 'program',
        text: [
          `这份资料：《${src.title}》（资料 id ${id}，${src.learned !== undefined ? `学习者的${src.learned.channel}` : '资料'}）。`,
          `原件（只读）：${original}`,
          `当前目录（就是这份资料给别的会话读的文字版）：${body}`,
          '纯文字的文件程序已经按原件里的相对路径放进当前目录了。原件里不是纯文字、要你处理的：',
          ...(files.length > 0 ? files.map((f) => `- ${f}`) : ['（没有）']),
          ...(src.classify !== undefined
            ? [
                `这份是学习者上传的，程序按扩展名先放成了「${src.learned !== undefined ? `学过的：${src.learned.channel}` : '资料'}」、归${src.owner.kind === 'learner' ? '学习者' : '本项目'}。先看内容判它归哪边、归谁，调 classify；判完再接着处理。`,
              ]
            : src.learned !== undefined
              ? [
                  `这份是学习者的${src.learned.channel}：处理完在当前目录写 说明.md（总结，见提示词）。`,
                ]
              : []),
        ].join('\n'),
      });
      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([
        done.then(() => false),
        new Promise<boolean>((r) => (timer = setTimeout(() => r(true), IMPORT_TIMEOUT_MS))),
      ]);
      clearTimeout(timer);
      if (timedOut) {
        this.stoppedImports.add(s.sessionId);
        await this.hub.stop(s.sessionId);
      }
      this.o.materials.refresh(id);
      const now = await this.o.materials.source(id);
      if (now?.status !== '处理中') return;
      const failed = (await this.hub.records(s.sessionId))
        .map((r) => r.record)
        .filter((r) => r.type === 'turn_failed')
        .at(-1);
      await this.o.materials.finishImport(id, files.length === 0 ? '可用' : '失败', [
        ...(files.length === 0 ? ['没写成总结（说明.md）'] : []),
        timedOut
          ? `导入会话 ${formatDuration(IMPORT_TIMEOUT_MS)} 没交回（${s.sessionId}）`
          : failed?.type === 'turn_failed'
            ? `导入会话没跑成（${s.sessionId}）：${failed.notice ?? failed.reason}`
            : `导入会话没交回就停了（${s.sessionId}）`,
      ]);
    });
  }

  private async liveImport(
    sessionId: string,
  ): Promise<{ src: MaterialSource } | { problem: string }> {
    const src = await this.importMaterialOf(sessionId);
    if (
      this.stoppedImports.has(sessionId) ||
      src.removed !== undefined ||
      src.status !== '处理中' ||
      src.processedBy?.at(-1) !== sessionId
    ) {
      return { problem: '这次导入已经结束（超时、服务重启或已重开），不能再改它；停下即可' };
    }
    return { src };
  }

  private importTools(sessionId: string): ToolSpec[] {
    return [
      {
        name: 'classify',
        description:
          '判这份上传归哪边、归谁（只在开场说要判时用，一次）：to = 资料 / 学过的；owner = 学习者 / 项目；reason 一句话。',
        input: {
          to: z.enum(['资料', '学过的']),
          channel: z.enum(['笔记', '对话记录']).optional(),
          owner: z.enum(['学习者', '项目']),
          reason: z.string(),
        },
        run: async (a) => {
          const initial = await this.liveImport(sessionId);
          if ('problem' in initial) return err(initial.problem);
          return this.withMaterialWrite(initial.src.id, async () => {
            const now = await this.liveImport(sessionId);
            if ('problem' in now) return err(now.problem);
            const src = now.src;
            const mainId = src.importedFrom;
            if (src.classify === undefined || mainId === undefined) return err('这份不用判');
            const to = a.to as '资料' | '学过的';
            const channel =
              to === '学过的'
                ? ((a.channel as '笔记' | '对话记录' | undefined) ?? '笔记')
                : undefined;
            const ownerWord = a.owner as '学习者' | '项目';
            const owner: MaterialOwner =
              ownerWord === '学习者'
                ? { kind: 'learner' }
                : { kind: 'project', projects: [mainId] };
            const was = src.classify;
            const classified = await this.o.materials.reclassify(
              src.id,
              channel !== undefined ? { channel } : undefined,
              owner,
            );
            const actualOwner = classified.owner.kind === 'learner' ? '学习者' : '项目';
            const had = (await this.learned.imports()).find(
              (x) => 'material' in x.ref && x.ref.material === src.id,
            );
            let imp = had?.id;
            if (channel !== undefined && had === undefined) {
              imp = (
                await this.learned.importMaterial({
                  material: src.id,
                  channel,
                  title: src.title,
                  project: mainId,
                })
              ).id;
            } else if (channel === undefined && had !== undefined) {
              await this.learned.removeImport(had.id);
              imp = undefined;
            }
            await this.hub.record(mainId, {
              type: 'upload_routed',
              at: this.iso(),
              upload: was.upload,
              file: was.file,
              routedTo: to,
              by: 'model',
              owner: actualOwner,
              reason: (a.reason as string).trim().slice(0, 80) || '导入时看内容判的',
              material: src.id,
              ...(imp !== undefined ? { import: imp } : {}),
            });
            return ok(
              channel !== undefined
                ? `记下了：学过的（${channel}），归${actualOwner}。接着处理，处理完写 说明.md 再 finish_import。`
                : `记下了：资料，归${actualOwner}。接着处理完 finish_import。`,
            );
          });
        },
      },
      {
        name: 'mineru',
        description: '把原件里的一个 PDF 交 MinerU 转成文字（按页段各一份 md，放进当前目录）。',
        input: { file: z.string().describe('原件里的相对路径') },
        run: async (a) => {
          const now = await this.liveImport(sessionId);
          if ('problem' in now) return err(now.problem);
          const r = await this.o.materials.mineru(now.src.id, a.file as string);
          if ('problem' in r) return err(r.problem);
          return ok(`转好了，写进当前目录：${r.files.join('、')}`);
        },
      },
      {
        name: 'finish_import',
        description:
          '都写好了再调用（一次，最后一步）：status 写 可用 / 部分可用 / 失败；note 写一句说明。',
        input: {
          status: z.enum(['可用', '部分可用', '失败']),
          note: z.string(),
        },
        run: async (a) => {
          const now = await this.liveImport(sessionId);
          if ('problem' in now) return err(now.problem);
          const src = now.src;
          const status = a.status as '可用' | '部分可用' | '失败';
          const note = (a.note as string).trim();
          await this.o.materials.finishImport(
            src.id,
            status,
            status === '可用' || note === '' ? [] : [note],
          );
          return ok('已交回，这次导入结束。');
        },
      },
    ];
  }

  // ───────────── 项目资料、上传与项目说明 ─────────────

  async projectOf(sessionId: string): Promise<string | undefined> {
    const map = new Map(this.hub.listSessions().map((s) => [s.sessionId, s]));
    const viaIndex = projectIn(map, sessionId);
    if (viaIndex !== undefined) return viaIndex;
    let cur = sessionId;
    for (let i = 0; i < 8; i++) {
      let recs: NumberedRecord[];
      try {
        recs = await this.hub.records(cur);
      } catch (e) {
        if (e instanceof NotFoundError) return undefined;
        throw e;
      }
      const opened = recs[0]?.record;
      if (opened?.type !== 'session_opened') return undefined;
      if (opened.kind === 'main') return opened.sessionId;
      const assigned = recs
        .map((r) => r.record)
        .filter((r) => r.type === 'thread_assigned')
        .at(-1);
      const next = assigned?.type === 'thread_assigned' ? assigned.projectId : opened.parent;
      if (next === undefined) return undefined;
      cur = next;
    }
    return undefined;
  }

  private async projectTitleOf(mainId: string): Promise<string> {
    const found = (await this.listProjects()).find((p) => p.mainSessionId === mainId);
    return found?.title ?? mainId;
  }

  private async requireProject(mainId: string): Promise<LogRecord[]> {
    const opened = await this.hub.opened(mainId);
    if (opened.kind !== 'main') throw new BadRequestError('这不是一个项目。');
    return (await this.hub.records(mainId)).map((r) => r.record);
  }

  mineruTokenSet(): Promise<boolean> {
    return this.o.materials.mineruTokenSet();
  }

  setMineruToken(token: string): Promise<void> {
    return this.o.materials.setMineruToken(token);
  }

  async materials(mainId: string): Promise<ProjectMaterialsResponse> {
    await this.requireProject(mainId);
    const views: ProjectMaterialView[] = (await this.o.materials.ofProject(mainId)).map((src) => ({
      material: src.id,
      title: src.title,
      kind: src.kind,
      addedAt: src.fetchedAt,
      origin: src.origin,
      ...(src.version !== '' ? { version: src.version } : {}),
      fetchedAt: src.fetchedAt,
      status: src.status,
      classificationPending: src.classify !== undefined,
      owner: src.owner,
      ...(src.learned !== undefined ? { learned: src.learned } : {}),
      ...(src.problems !== undefined ? { problems: src.problems } : {}),
    }));
    return { mainSessionId: mainId, materials: views, restricted: true };
  }

  private async withMaterialWrite<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.materialWrites.get(id) ?? Promise.resolve();
    const write = previous.then(operation, operation);
    this.materialWrites.set(id, write);
    try {
      return await write;
    } finally {
      if (this.materialWrites.get(id) === write) this.materialWrites.delete(id);
    }
  }

  async originalMaterialAny(id: string) {
    const source = await this.o.materials.source(id);
    if (source === undefined || source.removed !== undefined) {
      throw new NotFoundError('找不到这份资料');
    }
    return { source, directory: await this.o.materials.originalDir(id) };
  }

  async originalMaterial(mainId: string, id: string) {
    await this.requireProject(mainId);
    const source = await this.o.materials.source(id);
    if (source === undefined || !Materials.readableBy(source, mainId)) {
      throw new NotFoundError('本项目读不到这份资料');
    }
    return { source, directory: await this.o.materials.originalDir(id) };
  }

  async classifyMaterial(mainId: string, id: string, to: '资料' | '学过的') {
    return this.withMaterialWrite(id, () => this.classifyMaterialOnce(mainId, id, to));
  }

  private async classifyMaterialOnce(mainId: string, id: string, to: '资料' | '学过的') {
    const src = await this.requireReadable(mainId, id);
    if (src.status === '处理中') throw new BadRequestError('这份还在处理，完成后可以改分类');
    const learned =
      to === '学过的' ? { channel: src.learned?.channel ?? ('笔记' as const) } : undefined;
    try {
      await this.o.materials.setLearned(id, learned);
    } catch (error) {
      if (error instanceof MaterialError) throw new BadRequestError(error.message);
      throw error;
    }
    const imports = (await this.learned.imports()).filter(
      (x) => 'material' in x.ref && x.ref.material === id,
    );
    if (learned === undefined) {
      for (const item of imports) await this.learned.removeImport(item.id);
    } else if (imports.length === 0) {
      await this.learned.importMaterial({
        material: id,
        channel: learned.channel,
        project: mainId,
        title: src.title,
      });
    }
    await this.hub.record(mainId, {
      type: 'material_classification',
      at: this.iso(),
      to,
      by: 'learner',
      material: id,
    });
    return this.materials(mainId);
  }

  async addMaterial(
    mainId: string,
    req: Partial<AddMaterialRequest>,
  ): Promise<ProjectMaterialsResponse> {
    if (typeof req.kind !== 'string' || typeof req.origin !== 'string') {
      throw new BadRequestError('kind 与 origin 要是字符串');
    }
    await this.newMaterial(mainId, {
      kind: req.kind,
      origin: req.origin,
      ...(typeof req.title === 'string' ? { title: req.title } : {}),
      ...(typeof req.commit === 'string' ? { commit: req.commit } : {}),
    });
    return this.materials(mainId);
  }

  private async newMaterial(mainId: string, req: AddMaterialRequest): Promise<MaterialSource> {
    await this.requireProject(mainId);
    let src: MaterialSource;
    try {
      src = await this.o.materials.add(mainId, req);
    } catch (err) {
      if (err instanceof MaterialError) throw new BadRequestError(err.message);
      throw err;
    }
    await this.hub.record(mainId, {
      type: 'project_material',
      at: this.iso(),
      op: 'add',
      material: src.id,
    });
    return src;
  }

  private async requireReadable(mainId: string, id: string): Promise<MaterialSource> {
    await this.requireProject(mainId);
    const src = await this.o.materials.source(id);
    if (src === undefined || !Materials.readableBy(src, mainId)) {
      throw new BadRequestError(`本项目读不到这份资料：${id}`);
    }
    return src;
  }

  async removeMaterial(mainId: string, id: string): Promise<void> {
    return this.withMaterialWrite(id, () => this.removeMaterialOnce(mainId, id));
  }

  private async removeMaterialOnce(mainId: string, id: string): Promise<void> {
    await this.requireReadable(mainId, id);
    await this.o.materials.remove(id);
    await this.hub.record(mainId, {
      type: 'project_material',
      at: this.iso(),
      op: 'remove',
      material: id,
    });
  }

  async retryMaterial(mainId: string, id: string): Promise<ProjectMaterialsResponse> {
    await this.requireReadable(mainId, id);
    try {
      await this.o.materials.retry(id);
    } catch (err) {
      if (err instanceof MaterialError) throw new BadRequestError(err.message);
      throw err;
    }
    return this.materials(mainId);
  }

  async setMaterialOwner(
    mainId: string,
    id: string,
    to: 'learner' | 'project',
    projects: string[] | undefined,
    by: 'model' | 'learner',
  ): Promise<MaterialSource> {
    await this.requireReadable(mainId, id);
    let owner: MaterialOwner;
    if (to === 'learner') owner = { kind: 'learner' };
    else {
      const list = [
        ...new Set(projects !== undefined && projects.length > 0 ? projects : [mainId]),
      ];
      for (const p of list) {
        const opened = await this.hub.opened(p).catch((e: unknown) => {
          if (e instanceof NotFoundError) return undefined;
          throw e;
        });
        if (opened?.kind !== 'main') throw new BadRequestError(`没有这个项目：${p}`);
      }
      owner = { kind: 'project', projects: list };
    }
    const src = await this.o.materials.setOwner(id, owner);
    await this.hub.record(mainId, {
      type: 'material_owner',
      at: this.iso(),
      material: id,
      owner,
      by,
    });
    return src;
  }

  async upload(mainId: string, files: { path: string; data: Buffer }[]) {
    await this.requireProject(mainId);
    return this.uploads.save(mainId, files);
  }

  async uploadsOf(mainId: string) {
    await this.requireProject(mainId);
    return this.uploads.list(mainId);
  }

  async reroute(mainId: string, upload: string, file: string, to: '资料' | '学过的') {
    await this.requireProject(mainId);
    const current = (await this.uploads.list(mainId)).find(
      (x) => x.upload === upload && x.file === file,
    );
    return current?.material !== undefined
      ? this.withMaterialWrite(current.material, () =>
          this.uploads.reroute(mainId, upload, file, to),
        )
      : this.uploads.reroute(mainId, upload, file, to);
  }

  async instructions(mainId: string): Promise<ProjectInstructionsResponse> {
    await this.requireProject(mainId);
    const history: ProjectInstructionsResponse['history'] = [];
    for (const { line, record } of await this.hub.records(mainId)) {
      if (record.type === 'project_instructions') {
        history.push({
          at: record.at,
          by: record.by,
          text: record.text,
          line,
          ...(record.fromSession !== undefined ? { fromSession: record.fromSession } : {}),
        });
      }
    }
    return {
      text: history.at(-1)?.text ?? '',
      rev: history.at(-1)?.line ?? 0,
      history,
      limit: INSTRUCTIONS_LIMIT,
    };
  }

  /**
   * 改项目说明：只写项目账本，不再唤醒主对话 AI 转交；
   * 该项目下各讨论串在学习者下次发话时由 `turn_context` 水位线确定性追加通知。
   */
  async setInstructions(
    mainId: string,
    text: string,
    by: 'learner' | 'main' | 'loop' = 'learner',
    forLine?: number,
    expectedLine?: number,
    fromSession?: string,
  ): Promise<ProjectInstructionsResponse> {
    const previous = this.instructionWrites.get(mainId) ?? Promise.resolve();
    const write = previous.then(
      () => this.writeInstructions(mainId, text, by, forLine, expectedLine, fromSession),
      () => this.writeInstructions(mainId, text, by, forLine, expectedLine, fromSession),
    );
    this.instructionWrites.set(mainId, write);
    try {
      return await write;
    } finally {
      if (this.instructionWrites.get(mainId) === write) this.instructionWrites.delete(mainId);
    }
  }

  private async writeInstructions(
    mainId: string,
    text: string,
    by: 'learner' | 'main' | 'loop',
    forLine?: number,
    expectedLine?: number,
    fromSession?: string,
  ): Promise<ProjectInstructionsResponse> {
    await this.requireProject(mainId);
    const t = text.trim();
    if (t.length > INSTRUCTIONS_LIMIT) {
      throw new BadRequestError(
        `项目说明最多 ${String(INSTRUCTIONS_LIMIT)} 字，现在是 ${String(t.length)} 字；删掉一些再存`,
      );
    }
    const previous = await this.instructions(mainId);
    if (expectedLine !== undefined && expectedLine !== previous.rev) {
      throw new ConflictError('项目说明已经有新版；你的草稿已保留，请对照新版后保存');
    }
    if (t === previous.text) return previous;
    await this.hub.record(mainId, {
      type: 'project_instructions',
      at: this.iso(),
      text: t,
      by,
      ...(forLine !== undefined ? { forLine } : {}),
      ...(fromSession !== undefined ? { fromSession } : {}),
    });
    return this.instructions(mainId);
  }

  private lastProjectActivityAt(mainId: string, self: string): string | undefined {
    return this.hub
      .listSessions()
      .filter(
        (s) =>
          s.kind === 'loop' &&
          (s.projectId ?? s.parent) === mainId &&
          s.sessionId !== self &&
          !this.hub.isDeleted(s.sessionId),
      )
      .map((s) => s.lastVisibleAt ?? s.lastAt ?? s.openedAt)
      .sort((a, b) => b.localeCompare(a))[0];
  }

  private openingNow(lastAt: string | undefined): string {
    const since =
      lastAt !== undefined
        ? `，距本项目上次讨论（${localMinute(lastAt)}）隔了 ${gap(Date.now() - Date.parse(lastAt))}`
        : '';
    return `# 现在\n\n现在 ${localMinute(this.iso())}${since}。这是一个单栏学习讨论串，学习者眼前只有本串时间线（及分叉继承前缀）；他的发言在下面。`;
  }

  async changeMaterials(
    mainId: string,
    change: { remove?: string[] },
  ): Promise<ProjectMaterialsResponse> {
    const have = (await this.o.materials.ofProject(mainId)).map((m) => m.id);
    for (const name of change.remove ?? []) {
      const id = have.find((b) => b === name || b.trim() === name.trim());
      if (id !== undefined) await this.removeMaterial(mainId, id);
    }
    return this.materials(mainId);
  }

  async scopeOf(sessionId: string): Promise<string[]> {
    const main = await this.projectOf(sessionId);
    const list =
      main === undefined
        ? await this.o.materials.ofLearner()
        : await this.o.materials.ofProject(main);
    return list
      .filter((s) => s.status === '可用' || s.status === '部分可用' || s.status === '处理中')
      .map((s) => s.id);
  }

  async renameProject(mainId: string, title: string): Promise<void> {
    await this.requireProject(mainId);
    const t = title.trim();
    if (t === '') throw new BadRequestError('新名字不能为空');
    await this.hub.record(mainId, {
      type: 'project_title',
      at: this.iso(),
      title: t,
      source: 'learner',
    });
  }

  /** 学习者在现行单栏讨论串发话。 */
  async learnerSays(
    sessionId: string,
    text: string,
    quotes?: MessageQuote[],
    images?: string[],
  ): Promise<void> {
    const opened = await this.hub.opened(sessionId);
    if (opened.kind === 'main') {
      throw new BadRequestError(
        '项目主页已升级为纯确定性容器；请在项目主页直接开启一条讨论串再说话。',
      );
    }
    if (opened.kind !== 'loop') {
      throw new BadRequestError('这段对话是后台记录，不能直接发话。');
    }
    if (!isLinearLoop(opened.page)) throw new BadRequestError(OLD_LOOP);
    const meta = {
      ...(images !== undefined && images.length > 0 ? { images } : {}),
      ...(quotes !== undefined && quotes.length > 0 ? { quotes } : {}),
    };
    await this.hub.send(sessionId, { role: 'learner', text }, meta);
  }

  /** 删除讨论串（支持项目内讨论串与未归项目的随手快问串）。 */
  async deleteThread(threadId: string): Promise<void> {
    const opened = await this.hub.opened(threadId);
    if (opened.kind !== 'loop') {
      throw new BadRequestError('只能删除学习讨论串');
    }
    if (this.hub.isDeleted(threadId)) throw new BadRequestError('已经删除了');
    const mainId = await this.projectOf(threadId);
    const title = this.hub.labelOf(threadId).replace(/^「(.*)」.*$/, '$1');
    await this.hub.stop(threadId);
    this.tidier.abortIfRunning(threadId);
    await this.hub.record(mainId ?? threadId, {
      type: 'thread_deleted',
      at: this.iso(),
      session: threadId,
      title,
    });
  }

  async stopTurn(sessionId: string): Promise<void> {
    await this.hub.opened(sessionId);
    if (!(await this.hub.interrupt(sessionId))) throw new BadRequestError('这会儿没在生成');
  }

  async editLast(sessionId: string, text: string): Promise<void> {
    const opened = await this.hub.opened(sessionId);
    if (opened.kind !== 'loop' || !isLinearLoop(opened.page)) {
      throw new BadRequestError(OLD_LOOP);
    }
    const t = text.trim();
    if (t === '') throw new BadRequestError('改后的话不能是空的');
    if (this.hub.isRunning(sessionId)) throw new BadRequestError('还在生成，先点停止再改');
    const recs = await this.hub.records(sessionId);
    const last = recs.filter((r) => r.record.type === 'user_message').at(-1);
    if (last === undefined) throw new BadRequestError('还没有说过话');
    const said = recs.some(
      (r) =>
        r.line > last.line &&
        r.record.type === 'assistant_message' &&
        !recs.some((s) => s.line > r.line && s.record.type === 'turn_stopped'),
    );
    if (said) throw new BadRequestError('上一句已经有完整的回答了，直接接着说就好');
    const line = await this.hub.record(sessionId, {
      type: 'message_edited',
      at: this.iso(),
      line: last.line,
      text: t,
      by: 'learner',
    });
    await this.hub.send(
      sessionId,
      { role: 'learner', text: `学习者把上一句（第 ${String(last.line)} 行）改成：${t}` },
      { recorded: line },
    );
  }

  // ───────────── 归因校验与只读资料工具 ─────────────

  private async checkSessionLine(session: string, line: number): Promise<SessionLineKind> {
    if (this.hub.isDeleted(session)) return 'missing';
    const recs = await this.hub.records(session).catch((e: unknown) => {
      if (e instanceof NotFoundError) return [];
      throw e;
    });
    const r = recs.find((x) => x.line === line)?.record;
    if (r === undefined) return 'missing';
    if (
      r.type === 'user_message' ||
      r.type === 'component_action' ||
      (r.type === 'message_edited' && r.by === 'learner') ||
      (r.type === 'thread_message' && (r.cited?.length ?? 0) > 0)
    ) {
      return 'learner';
    }
    return 'other';
  }

  private async checkEngineeringRef(
    loopId: string,
    dirName: string,
    line: number,
  ): Promise<EngineeringRefCheck> {
    const projectId = await this.projectOf(loopId);
    if (projectId === undefined) {
      return {
        ok: false,
        humanProposedDecision: false,
        reason: '讨论串未归属项目，无绑定工程目录',
      };
    }
    const dirs = await this.boundEngineeringDirs(projectId);
    const dir = dirs.find((d) => d.name === dirName || d.id === dirName);
    if (dir === undefined) {
      return { ok: false, humanProposedDecision: false, reason: `未绑定工程目录 ${dirName}` };
    }
    const { entries } = await readEngineeringLog(dir);
    const hit = entries.find((e) => e.line === line);
    if (hit === undefined) {
      return {
        ok: false,
        humanProposedDecision: false,
        reason: `${dir.name}/engineering-log.jsonl 没有第 ${String(line)} 行有效记录`,
      };
    }
    if (hit.kind === 'decision' && hit.origin === 'human_proposed') {
      return { ok: true, humanProposedDecision: true };
    }
    return {
      ok: true,
      humanProposedDecision: false,
      reason:
        hit.kind !== 'decision'
          ? `第 ${String(line)} 行是 ${hit.kind} 而非学习者设计决策`
          : `origin=${hit.origin ?? '未标'}（非 human_proposed）`,
    };
  }

  async materialLines(ids: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const id of ids) {
      const s = await this.o.materials.source(id);
      if (s === undefined) continue;
      const owner = s.owner.kind === 'learner' ? '学习者' : '项目';
      const bytes = await this.o.materials.bodyBytes(id);
      const size =
        bytes === 0 ? '正文尚无内容' : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
      const guide = (await this.o.materials.guide(id))?.replace(/\s+/g, ' ').trim();
      out.push(
        `- ${id}｜${s.title}｜${s.kind}｜${owner}${s.learned === undefined ? '' : s.learned.channel === '对话记录' ? '·学过的（对话记录：AI 讲的不作讲解依据）' : `·学过的（${s.learned.channel}）`}｜版本 ${s.version || '—'}｜${s.fetchedAt.slice(0, 10)}｜${s.status}${s.status === '处理中' ? '（正文可能尚未齐全）' : ''}${s.classify !== undefined ? '｜类别与归属待判' : ''}${s.problems !== undefined ? `｜有问题：${s.problems.join('；')}` : ''}｜${size}${guide !== undefined && guide !== '' ? `｜说明：${guide.length > 300 ? `${guide.slice(0, 300)}…` : guide}` : ''}`,
      );
    }
    return out;
  }

  private scopeHint(scope: string[]): string {
    return `\n（只在本项目可读的 ${String(scope.length)} 份资料里检索）`;
  }

  private readTools(sessionId: string): ToolSpec[] {
    const inScope = async (material: string): Promise<string | undefined> => {
      const scope = await this.scopeOf(sessionId);
      return scope.includes(material)
        ? undefined
        : `本项目读不到这份资料：${material}（只读本项目的与学习者的；要用其他项目的资料，请学习者调整归属）`;
    };
    return [
      {
        name: 'materials_index',
        description:
          '不给资料 id：列出当前会话可读的静态资料清单；给资料 id：列出该份资料的文件清单。',
        input: { material: z.string().optional().describe('资料 id') },
        run: async (a) => {
          const material = a.material as string | undefined;
          if (material === undefined || material === '') {
            const scope = await this.scopeOf(sessionId);
            if (scope.length === 0) return ok('当前没有可读的静态资料');
            return ok((await this.materialLines(scope)).join('\n'));
          }
          const bad = await inScope(material);
          if (bad !== undefined) return err(bad);
          return ok(await this.o.materials.index(material));
        },
      },
      {
        name: 'read_material',
        description: '读资料中某文件的原文（带行号与引用出处标记）。',
        input: {
          material: z.string().describe('资料 id'),
          file: z.string().describe('资料内文件相对路径'),
          from_line: z.number().int().optional(),
          to_line: z.number().int().optional(),
        },
        run: async (a) => {
          const material = a.material as string;
          const file = a.file as string;
          const bad = await inScope(material);
          if (bad !== undefined) return err(bad);
          const r = await this.o.materials.lines(
            material,
            file,
            (a.from_line as number | undefined) ?? 1,
            (a.to_line as number | undefined) ?? Number.MAX_SAFE_INTEGER,
          );
          const body = r.lines.map((l) => `${String(l.n)}\t${l.text}`).join('\n');
          return ok(
            r.lines.length === 0
              ? `（文件共 ${String(r.total)} 行，无指定起始行后的内容）`
              : `${body}\n\n（引用时附：${formatCitation({ material, file, from: r.from, to: r.to })}）`,
          );
        },
      },
      {
        name: 'search_materials',
        description: '全文检索当前可读静态资料（空白分隔的词须同时命中同一段）。',
        input: {
          query: z.string(),
          material: z.string().optional().describe('限定某份资料 id'),
          limit: z.number().int().optional().describe('最多返回条数，默认 10'),
        },
        run: async (a) => {
          const material = (a.material as string | undefined) || undefined;
          if (material !== undefined) {
            const bad = await inScope(material);
            if (bad !== undefined) return err(bad);
          }
          const scope = await this.scopeOf(sessionId);
          if (scope.length === 0) return ok('当前没有可读的静态资料');
          const r = await this.o.sources.search(
            a.query as string,
            material,
            (a.limit as number | undefined) ?? 10,
            scope,
          );
          if (r.hits.length === 0) {
            return ok(`没找到同时含这些词的段落${this.scopeHint(scope)}`);
          }
          const rows = r.hits.map(
            (h) =>
              `《${h.materialTitle || h.material}》${h.num} ${h.title}｜${h.file} 第 ${String(h.line)} 行\n  ${h.snippet}\n  出处标记：${formatCitation({ material: h.material, file: h.file, from: h.line })}`,
          );
          return ok(
            `共 ${String(r.total)} 段命中，列出前 ${String(r.hits.length)}：\n${rows.join('\n')}${this.scopeHint(scope)}`,
          );
        },
      },
    ];
  }
}

function ok(text: string): Promise<ToolResult> {
  return Promise.resolve({ text });
}

function err(text: string): Promise<ToolResult> {
  return Promise.resolve({ text, isError: true });
}

function formatDuration(ms: number): string {
  const h = ms / 3_600_000;
  if (h < 1) return `${String(Math.round(ms / 60_000))} 分钟`;
  if (h < 48) return `${String(Math.round(h))} 小时`;
  return `${String(Math.round(h / 24))} 天`;
}

function mergeWatermarks(base: AckedWatermarks, own: AckedWatermarks): AckedWatermarks {
  const childRouteWatermarks: Record<string, number> = { ...base.childRouteWatermarks };
  for (const [cid, wl] of Object.entries(own.childRouteWatermarks)) {
    childRouteWatermarks[cid] = Math.max(childRouteWatermarks[cid] ?? 0, wl);
  }
  const engLogWatermarks: Record<string, number> = { ...base.engLogWatermarks };
  for (const [did, wl] of Object.entries(own.engLogWatermarks)) {
    engLogWatermarks[did] = Math.max(engLogWatermarks[did] ?? 0, wl);
  }
  return {
    openingDelivered: base.openingDelivered || own.openingDelivered,
    globalInstructionsRev: Math.max(base.globalInstructionsRev, own.globalInstructionsRev),
    projectInstructionsRev: Math.max(base.projectInstructionsRev, own.projectInstructionsRev),
    assignedProjectNotified: own.assignedProjectNotified ?? base.assignedProjectNotified,
    childRouteWatermarks,
    engLogWatermarks,
  };
}

function gap(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${String(m)} 分钟`;
  const h = Math.round(ms / 3_600_000);
  return h < 48 ? `${String(h)} 小时` : `${String(Math.round(h / 24))} 天`;
}
