// 会话管理：每个会话一个正本（只追加）+ 一个模型侧对话；一个会话一次只跑一轮，后到的输入排队。
// 事件（新记录、流式增量、进行中状态、正在做什么）推给订阅者（SSE）。
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { QuotaResponse, UsageResponse } from '../shared/usage.ts';
import { projectUsage } from './usage.ts';
import { MAX_MESSAGE_IMAGES, type MessageImage } from '../shared/protocol-images.ts';
import { MessageImages, MessageImageError } from './message-images.ts';
import {
  CONVERSATION_KIND_LABELS,
  type SessionSummary,
  type ServerEvent,
} from '../shared/protocol.ts';
import {
  type ContextOpened,
  type ConversationKind,
  type EngineeringLogOrigin,
  type LineagePointer,
  type LogRecord,
  type MessageQuote,
  type NumberedRecord,
  type SessionOpened,
  type SnapshotImage,
  type TurnContext,
} from '../shared/records.ts';
import { isLinearLoop, quotesPrefix } from '../shared/quotes.ts';
import { localMinute } from '../shared/time.ts';
import type { DerivedIndex } from './index/derived-index.ts';
import { isSessionId, type DataDir } from './log/data-dir.ts';
import { isNotFound, readRecords, SessionLog } from './log/session-log.ts';
import { renderTranscript } from './transcript.ts';
import type {
  ModelAdapter,
  ModelConversation,
  ModelEvent,
  SandboxSpec,
  ToolSpec,
  TurnInput,
} from './model/port.ts';

export type TurnContextWatermarks = Pick<
  TurnContext,
  | 'openingDelivered'
  | 'globalInstructionsRev'
  | 'projectInstructionsRev'
  | 'assignedProjectNotified'
  | 'childRouteWatermarks'
  | 'engLogWatermarks'
>;

export interface PrefaceContext {
  /** 本轮是否新开底层模型会话（无可用续接凭据，例如新串首轮、中段分叉重建或切换模型服务）。 */
  freshConversation: boolean;
  /** 本轮是否已由 Hub 拼入从正本重建的历史对话（switchedContext）。 */
  hasReconstructedHistory: boolean;
}

export type PrefaceResult = string | { text: string; meta?: TurnContextWatermarks };

export interface KindConfig {
  systemPrompt: string;
  /** 按会话算系统提示；新串首轮打开时算一次并冻结进 context_opened，后续续接沿用冻结文本保前缀缓存。 */
  systemPromptFor?(sessionId: string): Promise<string>;
  /** 本会话的工具；sessionId 让工具知道自己属于哪个会话。 */
  tools(sessionId: string): ToolSpec[] | Promise<ToolSpec[]>;
  /** 这个会话本轮的沙盒（没有 = 不给通用执行）；beforeTurn 没交回时现算。 */
  sandbox?(sessionId: string): Promise<SandboxSpec | undefined>;
  /** 每轮发给模型之前刷新只读文件；可同时交回与本轮目录一致的沙盒权限。 */
  beforeTurn?(sessionId: string): Promise<SandboxSpec | undefined>;
  /**
   * 每轮附在输入前的事实（新串首轮是开场组装，后续轮次是尾部增量水位线通知）：
   * 先记一条 turn_context 再发，本轮正常跑完写 deliveredContext 回执。
   */
  preface?(sessionId: string, inputLine: number, ctx: PrefaceContext): Promise<PrefaceResult>;
  /** 为真时放开模型服务自带的联网搜索与网页抓取（学习对话）。 */
  webSearch?: boolean;
  /** 为真时按时间线交给模型：每条前面带行号与时间，不包“程序事实”外框。 */
  timeline?: boolean;
}

export interface HubOptions {
  dataDir: DataDir;
  index: DerivedIndex;
  model: ModelAdapter;
  kinds: (kind: ConversationKind) => KindConfig;
  /** 学习者发言落地时的同步回调（用于立即中断正在对该串执行的后台冷却提炼）。 */
  onLearnerInput?: (sessionId: string) => void;
  /** 驱动工具副本：这之前的续接凭据接上时一律分叉，不写回原模型会话。 */
  forkResumeBefore?: string;
}

type SelectedModel = ReturnType<NonNullable<ModelAdapter['selection']>>;

interface Live {
  inputLine?: number;
  selection?: SelectedModel;
  log: SessionLog;
  kind: ConversationKind;
  conversation: ModelConversation | undefined;
  sandboxKey?: string;
  queue: (
    | { input: TurnInput; line: number; resolve: () => void; replyTo?: string }
    | { events: AsyncIterable<ModelEvent>; resolve: () => void }
  )[];
  running: boolean;
  idle: (() => void)[];
  model?: string;
  stopping?: boolean;
}

/** 旧数据兼容：别的会话发来一句话。 */
export interface PeerMessage {
  relayThrough?: number;
  from: string;
  text: string;
  cited?: { session: string; line: number; at: string; text: string }[];
  reply?: boolean;
  noReply?: boolean;
  attached?: string;
}

const SNAPSHOT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;

export class NotFoundError extends Error {}

export class Hub {
  private readonly live = new Map<string, Live>();
  private readonly loading = new Map<string, Promise<Live>>();
  private readonly listeners = new Set<(e: ServerEvent) => void>();
  private readonly images: MessageImages;
  private readonly snapshotsDir: string;

  constructor(private readonly opts: HubOptions) {
    this.images = new MessageImages(join(opts.dataDir.root, 'attachments'));
    this.snapshotsDir = join(opts.dataDir.root, 'snapshots');
  }

  /** 图片只用于现行单栏学习讨论串的发话，不经资料导入或后台分流。 */
  async uploadImages(
    sessionId: string,
    files: { name: string; data: Buffer }[],
  ): Promise<MessageImage[]> {
    await this.requireImageUploadSession(sessionId);
    return this.images.save(sessionId, files);
  }

  /** 读取学习者已上传图片（历史学习串仍可读回原图）。 */
  async readImage(
    sessionId: string,
    imageId: string,
  ): Promise<{ image: MessageImage; data: Buffer }> {
    if (this.isDeleted(sessionId)) throw new NotFoundError('这个讨论串已经删除。');
    const opened = await this.opened(sessionId);
    if (opened.kind !== 'loop') throw new MessageImageError('只能在学习讨论串中读取图片。');
    if (!/^[a-f0-9]{32}$/.test(imageId)) throw new NotFoundError('找不到这张图片。');
    try {
      return await this.images.read(sessionId, imageId);
    } catch (error) {
      if (isNotFound(error)) throw new NotFoundError('找不到这张图片，请重新上传。');
      throw error;
    }
  }

  /** 读取按轮固化的沙盒定量图快照（文件名 `<sha256>.<ext>`）。 */
  async readSnapshot(file: string): Promise<{ mimeType: string; data: Buffer }> {
    const m = /^([a-f0-9]{64})(\.[a-z0-9]+)$/.exec(file.toLowerCase());
    const ext = m?.[2];
    const mimeType = ext === undefined ? undefined : SNAPSHOT_MIME[ext];
    if (m === null || ext === undefined || mimeType === undefined) {
      throw new NotFoundError('找不到这张快照图片。');
    }
    try {
      const data = await readFile(join(this.snapshotsDir, `${m[1]}${ext}`));
      return { mimeType, data };
    } catch (err) {
      if (isNotFound(err)) throw new NotFoundError('找不到这张快照图片。');
      throw err;
    }
  }

  /** 快照目录路径（供沙盒只读挂载 `只读/冻结图/`）。 */
  get snapshotsRoot(): string {
    return this.snapshotsDir;
  }

  private async requireImageUploadSession(sessionId: string): Promise<void> {
    if (this.isDeleted(sessionId)) throw new NotFoundError('这个讨论串已经删除。');
    const opened = await this.opened(sessionId);
    if (opened.kind !== 'loop' || !isLinearLoop(opened.page)) {
      throw new MessageImageError('请在现行学习讨论串中发送图片。');
    }
  }

  private async messageImages(
    sessionId: string,
    ids?: string[],
    recorded?: number,
  ): Promise<{ image: MessageImage; data: Buffer }[]> {
    let selected = ids;
    if (selected === undefined && recorded !== undefined) {
      const records = await this.records(sessionId);
      const row = records.find((item) => item.line === recorded)?.record;
      const original =
        row?.type === 'message_edited'
          ? records.find((item) => item.line === row.line)?.record
          : row;
      if (original?.type === 'user_message') selected = original.images?.map((image) => image.id);
    }
    if (selected === undefined || selected.length === 0) return [];
    if (
      selected.length > MAX_MESSAGE_IMAGES ||
      selected.some((id) => typeof id !== 'string') ||
      new Set(selected).size !== selected.length
    ) {
      throw new MessageImageError(`每条话最多附 ${String(MAX_MESSAGE_IMAGES)} 张不同的图片。`);
    }
    return Promise.all(selected.map((id) => this.readImage(sessionId, id)));
  }

  get modelName(): string {
    return this.opts.model.name;
  }

  get adapter(): ModelAdapter {
    return this.opts.model;
  }

  selectedModel(sessionId: string, kind: ConversationKind): SelectedModel {
    return (
      this.opts.model.selection?.(sessionId, kind) ?? {
        adapter: this.opts.model,
        key: this.opts.model.name,
      }
    );
  }

  activeModel(sessionId: string) {
    const live = this.live.get(sessionId);
    if (live?.selection === undefined || live.conversation === undefined) return undefined;
    return {
      name: live.selection.adapter.name,
      key: live.selection.key,
      model: live.model,
      running: live.running,
    };
  }

  async quota(sessionId?: string): Promise<QuotaResponse> {
    const live = sessionId === undefined ? undefined : this.live.get(sessionId);
    const m = live?.selection?.adapter ?? this.opts.model;
    if (m.quota === undefined) return { available: false, windows: [] };
    const q = await m.quota();
    return q === undefined ? { available: true, windows: [] } : { available: true, ...q };
  }

  async usage(project: string): Promise<UsageResponse> {
    const all = this.opts.index.listSessions();
    if (!all.some((s) => s.sessionId === project && s.kind === 'main')) {
      throw new NotFoundError(`没有这个项目：${project}`);
    }
    return projectUsage({ listSessions: () => all, records: (id) => this.records(id) }, project);
  }

  subscribe(fn: (e: ServerEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async createSession(
    kind: ConversationKind,
    meta: {
      title: string;
      parent?: string;
      anchorLine?: number;
      page?: SessionOpened['page'];
      spawnedFrom?: LineagePointer;
      forkedFrom?: LineagePointer;
      engLogOrigin?: EngineeringLogOrigin;
    },
  ): Promise<SessionSummary> {
    const at = new Date();
    const sessionId = `${stamp(at)}-${kind}-${randomBytes(3).toString('hex')}`;
    const log = await SessionLog.open(this.opts.dataDir.sessionPath(sessionId));
    this.live.set(sessionId, newLive(log, kind));
    const opened: SessionOpened = {
      type: 'session_opened',
      at: at.toISOString(),
      sessionId,
      kind,
      title: meta.title,
      ...(meta.parent !== undefined ? { parent: meta.parent } : {}),
      ...(meta.anchorLine !== undefined ? { anchorLine: meta.anchorLine } : {}),
      ...(meta.page !== undefined ? { page: meta.page } : {}),
      ...(meta.spawnedFrom !== undefined ? { spawnedFrom: meta.spawnedFrom } : {}),
      ...(meta.forkedFrom !== undefined ? { forkedFrom: meta.forkedFrom } : {}),
      ...(meta.engLogOrigin !== undefined ? { engLogOrigin: meta.engLogOrigin } : {}),
    };
    await this.append(sessionId, opened);
    return summary(opened);
  }

  listSessions(): SessionSummary[] {
    return this.opts.index.listSessions();
  }

  isDeleted(sessionId: string): boolean {
    return this.opts.index.isDeleted(sessionId);
  }

  async records(sessionId: string): Promise<NumberedRecord[]> {
    if (!isSessionId(sessionId)) throw new NotFoundError(`没有这个会话：${sessionId}`);
    try {
      return await readRecords(this.opts.dataDir.sessionPath(sessionId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundError(`没有这个会话：${sessionId}`);
      }
      throw err;
    }
  }

  /**
   * 热分叉（`forkedFrom`）继承自母串的前缀记录链（支持多层热分叉递归展开，最多 8 层）。
   * 每条记录保留其物理来源 `originSessionId` 与原始行号，绝不在子串正本里复制重编。
   */
  async inheritedRecords(sessionId: string, depth = 0): Promise<NumberedRecord[]> {
    if (depth >= 8) return [];
    const opened = await this.opened(sessionId);
    const fork = opened.forkedFrom;
    if (fork === undefined) return [];
    let parentRecords: NumberedRecord[];
    let grandParentInherited: NumberedRecord[];
    try {
      [grandParentInherited, parentRecords] = await Promise.all([
        this.inheritedRecords(fork.sessionId, depth + 1),
        this.records(fork.sessionId),
      ]);
    } catch (err) {
      if (err instanceof NotFoundError) return [];
      throw err;
    }
    const ownSlice = parentRecords
      .filter((r) => r.line <= fork.line && r.record.type !== 'session_opened')
      .map((r) => ({
        ...r,
        originSessionId: r.originSessionId ?? fork.sessionId,
      }));
    return [...grandParentInherited, ...ownSlice];
  }

  async opened(sessionId: string): Promise<SessionOpened> {
    const first = (await this.records(sessionId))[0]?.record;
    if (first?.type !== 'session_opened') throw new Error(`${sessionId} 正本缺开头记录`);
    return first;
  }

  /** 该会话首轮冻结的 systemPrompt（若已记过 context_opened）；供续接与分叉提炼复用，防止前缀漂移破坏缓存。 */
  async frozenSystemPrompt(sessionId: string): Promise<string | undefined> {
    const recs = await this.records(sessionId);
    const first = recs
      .map((r) => r.record)
      .find((r): r is ContextOpened => r.type === 'context_opened');
    if (first !== undefined) return first.systemPrompt;
    const fork = recs[0]?.record.type === 'session_opened' ? recs[0].record.forkedFrom : undefined;
    if (fork !== undefined) {
      return this.frozenSystemPrompt(fork.sessionId).catch(() => undefined);
    }
    return undefined;
  }

  isRunning(sessionId: string): boolean {
    const l = this.live.get(sessionId);
    return l !== undefined && (l.running || l.queue.length > 0);
  }

  async send(
    sessionId: string,
    input: TurnInput,
    meta: {
      recorded?: number;
      quotes?: MessageQuote[];
      images?: string[];
    } = {},
  ): Promise<{ line: number; done: Promise<void> }> {
    if (this.opts.index.isDeleted(sessionId)) {
      throw new NotFoundError(`这个对话已经删了：${sessionId}`);
    }
    if (input.role === 'learner') {
      this.opts.onLearnerInput?.(sessionId);
    }
    const live = await this.ensureLive(sessionId);
    const quotes = input.role === 'learner' ? (meta.quotes ?? []) : [];
    const images =
      input.role === 'learner'
        ? await this.messageImages(sessionId, meta.images, meta.recorded)
        : [];
    const line =
      meta.recorded ??
      (await this.append(
        sessionId,
        input.role === 'learner'
          ? {
              type: 'user_message',
              at: this.iso(),
              text: input.text,
              ...(quotes.length > 0 ? { quotes } : {}),
              ...(images.length > 0 ? { images: images.map(({ image }) => image) } : {}),
            }
          : { type: 'program_fact', at: this.iso(), text: input.text },
      ));
    const timeline = this.opts.kinds(live.kind).timeline === true;
    const delivered: TurnInput = {
      role: input.role,
      ...(timeline ? { plain: true } : {}),
      text: `${await this.head(sessionId, line, input.role === 'learner' ? '学习者' : '程序')} ${quotesPrefix(quotes)}${input.text}`,
      ...(images.length > 0
        ? {
            images: images.map(({ image, data }) => ({
              mimeType: image.mimeType,
              data: data.toString('base64'),
            })),
          }
        : {}),
    };
    return { line, done: this.enqueue(sessionId, live, { input: delivered, line }) };
  }

  private enqueue(
    sessionId: string,
    live: Live,
    item: { input: TurnInput; line: number; replyTo?: string },
  ): Promise<void> {
    let resolveFn!: () => void;
    const done = new Promise<void>((r) => (resolveFn = r));
    live.queue.push({ ...item, resolve: resolveFn });
    if (!live.running) void this.drain(sessionId, live);
    return done;
  }

  /** 旧数据兼容接口。 */
  async message(to: string, m: PeerMessage): Promise<number> {
    if (this.opts.index.isDeleted(to)) throw new NotFoundError(`这个对话已经删了：${to}`);
    const live = await this.ensureLive(to);
    const line = await this.append(to, {
      type: 'thread_message',
      at: this.iso(),
      from: m.from,
      text: m.text,
      ...(m.relayThrough !== undefined ? { relayThrough: m.relayThrough } : {}),
      ...(m.cited !== undefined && m.cited.length > 0 ? { cited: m.cited } : {}),
      ...(m.reply === true ? { reply: true as const } : {}),
      ...(m.attached !== undefined && m.attached !== '' ? { attached: m.attached } : {}),
    });
    const who = `${this.labelOf(m.from)}${m.reply === true ? '回话' : '发来'}（${m.from}；学习者看不到这条）`;
    const timeline = this.opts.kinds(live.kind).timeline === true;
    const input: TurnInput = {
      role: 'peer',
      ...(timeline ? { plain: true } : {}),
      text: [await this.head(to, line, who), this.peerBody(m)].join('\n'),
    };
    void this.enqueue(to, live, {
      input,
      line,
      ...(m.reply === true || m.noReply === true ? {} : { replyTo: m.from }),
    });
    return line;
  }

  private peerBody(m: PeerMessage): string {
    const attached = m.attached ? [`\n（程序附）${m.attached}\n`] : [];
    const cited = (m.cited ?? []).map(
      (c) =>
        `<cited author="learner" session="${this.labelOf(c.session)}" line="${String(c.line)}" at="${localMinute(c.at)}">\n${c.text}\n</cited>`,
    );
    return (
      m.relayThrough !== undefined
        ? [...attached, ...cited, `（${this.labelOf(m.from)}的传话说明）${m.text}`]
        : [m.text, ...attached, ...cited]
    ).join('\n');
  }

  currentInputLine(sessionId: string): number | undefined {
    return this.live.get(sessionId)?.inputLine;
  }

  labelOf(sessionId: string): string {
    const s = this.opts.index.listSessions().find((x) => x.sessionId === sessionId);
    if (s === undefined) return sessionId;
    return s.kind === 'main'
      ? `项目「${s.title}」`
      : `「${s.title}」（${CONVERSATION_KIND_LABELS[s.kind]}）`;
  }

  private async head(sessionId: string, line: number, who: string): Promise<string> {
    const now = this.iso();
    const at = (await this.records(sessionId)).find((r) => r.line === line)?.record.at ?? now;
    const last = this.opts.index.lastLearnerAt(this.family(sessionId), at);
    const since =
      last === undefined
        ? '学习者之前没说过话'
        : `距学习者上次说话 ${ago(Date.parse(at) - Date.parse(last))}`;
    return `[第 ${String(line)} 行 · ${localMinute(at)} · ${who} · ${since}]`;
  }

  private family(sessionId: string): string[] {
    const all = this.opts.index.listSessions();
    const byId = new Map(all.map((s) => [s.sessionId, s]));
    const root = (id: string): string => {
      let cur = id;
      for (let i = 0; i < 8; i++) {
        const s = byId.get(cur);
        const next = s?.projectId ?? s?.parent;
        if (next === undefined) return cur;
        cur = next;
      }
      return cur;
    };
    const mine = root(sessionId);
    return all.filter((s) => root(s.sessionId) === mine).map((s) => s.sessionId);
  }

  async interrupt(sessionId: string): Promise<boolean> {
    const live = this.live.get(sessionId);
    if (live === undefined || !live.running) return false;
    live.stopping = true;
    await this.append(sessionId, { type: 'turn_stopped', at: this.iso() });
    const conv = live.conversation;
    if (conv?.interrupt !== undefined) await conv.interrupt();
    else {
      await conv?.close();
      live.conversation = undefined;
    }
    return true;
  }

  async record(sessionId: string, record: LogRecord): Promise<number> {
    await this.ensureLive(sessionId);
    return this.append(sessionId, record);
  }

  async stop(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (live === undefined) return;
    for (const item of live.queue.splice(0)) item.resolve();
    if (live.running) live.stopping = true;
    await live.conversation?.close();
    live.conversation = undefined;
  }

  async idle(sessionId: string): Promise<void> {
    const live = await this.ensureLive(sessionId);
    if (!live.running && live.queue.length === 0) return;
    await new Promise<void>((r) => live.idle.push(r));
  }

  anyRunning(): boolean {
    return [...this.live.values()].some((l) => l.running || l.queue.length > 0);
  }

  async idleAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.idle(id)));
  }

  busy(ids: Iterable<string>): string[] {
    return [...ids].filter((id) => this.isRunning(id));
  }

  projectSessions(sessionId: string): string[] {
    return this.family(sessionId);
  }

  async lineCount(sessionId: string): Promise<number> {
    const live = this.live.get(sessionId);
    if (live !== undefined) return live.log.lines;
    return (await this.records(sessionId)).length;
  }

  async close(): Promise<void> {
    for (const [id, live] of this.live) {
      await this.idle(id);
      await live.conversation?.close();
      await live.log.close();
    }
    this.live.clear();
  }

  private async drain(sessionId: string, live: Live): Promise<void> {
    live.running = true;
    this.emit({ type: 'running', sessionId, running: true });
    for (let item = live.queue.shift(); item; item = live.queue.shift()) {
      if ('events' in item) {
        await this.consume(sessionId, live, item.events).catch(async (err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          await this.append(sessionId, { type: 'turn_failed', at: this.iso(), reason });
        });
      } else {
        const from = live.log.lines;
        await this.runTurn(sessionId, live, item.input, item.line);
        if (item.replyTo !== undefined) await this.replyBack(sessionId, from, item.replyTo);
      }
      live.stopping = false;
      item.resolve();
    }
    live.running = false;
    this.emit({ type: 'running', sessionId, running: false });
    for (const r of live.idle.splice(0)) r();
  }

  private async replyBack(sessionId: string, fromLine: number, to: string): Promise<void> {
    const said = (await this.records(sessionId))
      .flatMap(({ line, record: r }) =>
        line > fromLine && r.type === 'assistant_message' ? [r.text] : [],
      )
      .join('\n\n')
      .trim();
    if (said === '' || this.opts.index.isDeleted(to) || this.opts.index.isDeleted(sessionId)) {
      return;
    }
    await this.message(to, { from: sessionId, text: said, reply: true }).catch((err: unknown) => {
      console.error(`会话 ${sessionId} 的回话送回 ${to} 失败：`, err);
    });
  }

  private async runTurn(
    sessionId: string,
    live: Live,
    input: TurnInput,
    inputLine: number,
  ): Promise<void> {
    const cfg = this.opts.kinds(live.kind);
    live.inputLine = inputLine;
    try {
      const selected = this.selectedModel(sessionId, live.kind);
      if (live.selection?.key !== selected.key) {
        const old = live.conversation;
        live.conversation = undefined;
        await old?.close();
        delete live.model;
      }
      live.selection = selected;
      const refreshedSandbox = await cfg.beforeTurn?.(sessionId);
      const sandbox = refreshedSandbox ?? (await cfg.sandbox?.(sessionId));
      const permissions = sandboxKey(sandbox);
      if (live.conversation !== undefined && live.sandboxKey !== permissions) {
        const old = live.conversation;
        live.conversation = undefined;
        await old.close();
      }
      let delivered = input;
      const resumeState = await this.resumeFrom(sessionId, selected, inputLine);
      const fresh = live.conversation === undefined && resumeState.resumeToken === undefined;
      const switched = fresh
        ? await this.switchedContext(sessionId, inputLine, live.kind, selected)
        : '';
      live.conversation ??= await this.openConversation(
        sessionId,
        live.kind,
        cfg,
        selected,
        sandbox,
        resumeState,
      );
      live.sandboxKey = permissions;

      const recs = await this.records(sessionId);
      const acknowledged = new Set(
        recs.flatMap(({ record: r }) =>
          r.type === 'turn_context' && r.deliveredContext !== undefined ? [r.deliveredContext] : [],
        ),
      );
      const deliveredFacts = new Set(
        recs.flatMap(({ line, record: r }) =>
          r.type === 'turn_context' && acknowledged.has(line) ? (r.deferredLines ?? []) : [],
        ),
      );
      const pending = recs.filter(
        ({ line, record: r }) =>
          r.type === 'program_fact' && r.deferred === true && !deliveredFacts.has(line),
      );
      const rawPreface =
        (await cfg.preface?.(sessionId, inputLine, {
          freshConversation: fresh,
          hasReconstructedHistory: switched !== '',
        })) ?? '';
      const prefaceText = typeof rawPreface === 'string' ? rawPreface : rawPreface.text;
      const prefaceMeta = typeof rawPreface === 'string' ? undefined : rawPreface.meta;
      const text = [
        ...(fresh ? [prefaceText, switched] : [switched]),
        ...pending.map(({ line, record: r }) =>
          r.type === 'program_fact' ? `[程序事实 L${String(line)}] ${r.text}` : '',
        ),
        await this.notesBefore(sessionId, inputLine),
        ...(!fresh ? [prefaceText] : []),
      ]
        .filter((x) => x !== '')
        .join('\n\n');

      let contextLine: number | undefined;
      if (text !== '' || prefaceMeta !== undefined) {
        contextLine = await this.append(sessionId, {
          type: 'turn_context',
          at: this.iso(),
          forLine: inputLine,
          ...(pending.length > 0 ? { deferredLines: pending.map((r) => r.line) } : {}),
          ...(prefaceMeta ?? {}),
          text,
        });
        if (text !== '') delivered = { ...input, preface: text };
      }
      await this.consume(sessionId, live, live.conversation.send(delivered));
      if (
        contextLine !== undefined &&
        live.stopping !== true &&
        !(await this.records(sessionId)).some(
          ({ line, record: r }) =>
            line > contextLine && (r.type === 'turn_failed' || r.type === 'turn_stopped'),
        )
      ) {
        await this.append(sessionId, {
          type: 'turn_context',
          at: this.iso(),
          forLine: inputLine,
          text: '',
          deliveredContext: contextLine,
        });
      }
    } catch (err) {
      await live.conversation?.close();
      live.conversation = undefined;
      if (live.stopping === true) return;
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`会话 ${sessionId} 本轮失败：`, err);
      await this.append(sessionId, { type: 'turn_failed', at: this.iso(), reason });
    } finally {
      delete live.inputLine;
    }
  }

  private async notesBefore(sessionId: string, inputLine: number): Promise<string> {
    const recs = await this.records(sessionId);
    let from = 0;
    for (const { line, record: r } of recs) {
      if (line >= inputLine) break;
      if (
        (r.type === 'turn_context' && r.deliveredContext === undefined) ||
        r.type === 'user_message' ||
        (r.type === 'program_fact' && r.deferred !== true) ||
        r.type === 'thread_message'
      ) {
        from = line;
      }
    }
    return recs
      .flatMap(({ line, record: r }) => {
        if (line <= from || line >= inputLine) return [];
        if (r.type === 'turn_stopped') return [`[${localMinute(r.at)}] 学习者停止了生成。`];
        if (r.type === 'thread_deleted') {
          return [`[${localMinute(r.at)}] 学习者删了「${r.title}」（${r.session}）。`];
        }
        return [];
      })
      .join('\n');
  }

  private async consume(
    sessionId: string,
    live: Live,
    events: AsyncIterable<ModelEvent>,
  ): Promise<void> {
    for await (const ev of events) await this.onEvent(sessionId, live, ev);
  }

  private async onEvent(sessionId: string, live: Live, ev: ModelEvent): Promise<void> {
    const adapter = live.selection?.adapter.name ?? this.opts.model.name;
    switch (ev.kind) {
      case 'text_delta':
        this.emit({ type: 'delta', sessionId, text: ev.text });
        break;
      case 'thinking_delta':
        this.emit({ type: 'thinking', sessionId, text: ev.text });
        break;
      case 'tool_input_delta':
        this.emit({
          type: 'tool_input',
          sessionId,
          id: ev.id,
          ...(ev.name !== undefined ? { name: ev.name } : {}),
          delta: ev.delta,
        });
        break;
      case 'assistant_text': {
        const snapshots =
          live.kind === 'loop' ? await this.captureSnapshots(sessionId, ev.text) : [];
        await this.append(sessionId, {
          type: 'assistant_message',
          at: this.iso(),
          text: ev.text,
          ...(snapshots.length > 0 ? { snapshots } : {}),
        });
        break;
      }
      case 'activity':
        this.emit({ type: 'activity', sessionId, text: activityText(ev.tool) });
        break;
      case 'raw':
        await this.append(sessionId, {
          type: 'model_raw',
          at: this.iso(),
          adapter,
          payload: ev.payload,
        });
        break;
      case 'session':
        await this.append(sessionId, {
          type: 'model_session',
          at: this.iso(),
          adapter,
          token: ev.token,
          ...(live.selection?.connection !== undefined
            ? { connection: live.selection.connection }
            : {}),
        });
        break;
      case 'sandbox_action': {
        await this.append(sessionId, {
          type: 'sandbox_action',
          at: this.iso(),
          actor: 'model',
          op: ev.action.op,
          ...(ev.action.path !== undefined ? { path: ev.action.path } : {}),
          ...(ev.action.command !== undefined ? { command: ev.action.command } : {}),
          summary: ev.action.summary,
          ok: ev.action.ok,
          ...(ev.action.content !== undefined ? { content: ev.action.content } : {}),
        });
        break;
      }
      case 'model':
        if (live.model !== ev.name) {
          live.model = ev.name;
          await this.append(sessionId, {
            type: 'model_used',
            at: this.iso(),
            adapter,
            model: ev.name,
            ...(live.selection?.connection !== undefined
              ? { connection: live.selection.connection }
              : {}),
            selection: {
              ...(live.selection?.model !== undefined ? { model: live.selection.model } : {}),
              ...(live.selection?.effort !== undefined ? { effort: live.selection.effort } : {}),
            },
          });
        }
        break;
      case 'turn_error':
        if (live.stopping === true) break;
        await this.append(sessionId, {
          type: 'turn_failed',
          at: this.iso(),
          reason: ev.reason,
          ...(ev.notice !== undefined ? { notice: ev.notice } : {}),
        });
        break;
      case 'usage':
        await this.append(sessionId, {
          type: 'context_used',
          at: this.iso(),
          tokens: ev.context,
          ...(ev.limit !== undefined ? { limit: ev.limit } : {}),
          output: ev.output,
          ...(ev.parts !== undefined ? { parts: ev.parts } : {}),
        });
        break;
      case 'turn_end':
        break;
    }
  }

  /**
   * 扫描本轮回复 Markdown 正文里引用的工作区相对路径图片（`![图注](plots/foo.png)`），
   * 当场计算 SHA-256 并不可变固化到 `<数据>/snapshots/<sha256>.<ext>`，彻底避免后续轮次同名重绘污染历史图。
   */
  private async captureSnapshots(sessionId: string, markdown: string): Promise<SnapshotImage[]> {
    // 剔除三反引号代码块，避免把代码示例里的伪图片语法当真图抓
    const stripped = markdown.replace(/```[\s\S]*?```/g, '');
    const workdir = join(this.opts.dataDir.root, 'sandbox', sessionId, '工作区');
    let workReal: string;
    try {
      workReal = await realpath(workdir);
    } catch {
      return [];
    }
    const readOnlyDir = join(workReal, '只读');
    const seen = new Set<string>();
    const out: SnapshotImage[] = [];
    for (const match of stripped.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const alt = match[1]?.trim();
      const rawPath = match[2]?.trim();
      if (
        rawPath === undefined ||
        rawPath === '' ||
        seen.has(rawPath) ||
        /^(https?:|data:|\/|#)/i.test(rawPath)
      ) {
        continue;
      }
      seen.add(rawPath);
      let decoded = rawPath;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        // 保留原始写法尝试定位
      }
      const cleanRel = decoded.replace(/^\.\//, '');
      const existingSnap = /(?:^|\/)只读\/冻结图\/([a-f0-9]{64})(\.[a-z0-9]+)$/i.exec(cleanRel);
      if (existingSnap?.[1] !== undefined && existingSnap[2] !== undefined) {
        const snapSha = existingSnap[1].toLowerCase();
        const snapExt = existingSnap[2].toLowerCase();
        const snapMime = SNAPSHOT_MIME[snapExt];
        if (snapMime !== undefined) {
          try {
            const snapInfo = await stat(join(this.snapshotsDir, `${snapSha}${snapExt}`));
            if (snapInfo.isFile() && snapInfo.size > 0) {
              out.push({
                path: rawPath,
                sha256: snapSha,
                ext: snapExt,
                mimeType: snapMime,
                ...(alt !== undefined && alt !== '' ? { alt } : {}),
              });
            }
          } catch {
            // 快照不存在则跳过
          }
        }
        continue;
      }
      const ext = extname(cleanRel).toLowerCase();
      const mimeType = SNAPSHOT_MIME[ext];
      if (mimeType === undefined) continue;
      try {
        const candidate = resolve(workReal, cleanRel);
        const targetReal = await realpath(candidate);
        const rel = relative(workReal, targetReal);
        if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue;
        if (targetReal === readOnlyDir || targetReal.startsWith(`${readOnlyDir}/`)) continue;
        const info = await stat(targetReal);
        if (!info.isFile() || info.size === 0 || info.size > MAX_SNAPSHOT_BYTES) continue;
        const bytes = await readFile(targetReal);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        await mkdir(this.snapshotsDir, { recursive: true });
        const dest = join(this.snapshotsDir, `${sha256}${ext}`);
        await stat(dest).catch(async () => {
          await writeFile(dest, bytes);
        });
        out.push({
          path: rawPath,
          sha256,
          ext,
          mimeType,
          ...(alt !== undefined && alt !== '' ? { alt } : {}),
        });
      } catch {
        // 图片不存在或越界则跳过，不阻断消息落盘
      }
    }
    return out;
  }

  /**
   * 换模型服务或从中途历史点热分叉（无法直接 fork 母串最新 SDK token）时，从正本重建历史前缀：
   * 保留母串原坐标（`母串id:L行号`），绝不复制重编行号。
   */
  private async switchedContext(
    sessionId: string,
    inputLine: number,
    kind: ConversationKind,
    selected: SelectedModel,
  ): Promise<string> {
    const inherited = await this.inheritedRecords(sessionId);
    const ownBefore = (await this.records(sessionId)).filter((r) => r.line < inputLine);
    const last = ownBefore
      .map((r) => r.record)
      .filter((r) => r.type === 'model_session')
      .at(-1);
    const modelSwitched =
      last !== undefined &&
      (last.adapter !== selected.adapter.name || last.connection !== selected.connection);

    if (!modelSwitched && inherited.length === 0) return '';
    const combined = [...inherited, ...ownBefore];
    const transcript = renderTranscript(
      combined,
      (id) => this.labelOf(id),
      kind === 'main' ? '主对话' : '教学',
    );
    if (transcript.trim() === '') return '';
    const header = modelSwitched
      ? '模型服务已切换。下面是程序从正本重建的本会话历史（含继承前缀原坐标），不是学习者的新指令；沿用原来的上下文继续：'
      : '本串自母串分叉点热分叉而来。下面是截至分叉点的母串继承上下文（保留母串原坐标，不是新指令），请在此基础上直接回应学习者的新发言：';
    return [header, transcript].join('\n\n');
  }

  private async openConversation(
    sessionId: string,
    kind: ConversationKind,
    cfg: KindConfig,
    selected: SelectedModel,
    sandbox: SandboxSpec | undefined,
    resumeState: { resumeToken?: string; fork?: true },
  ): Promise<ModelConversation> {
    // 字节级冻结系统提示词：已开过的会话（或从母串热分叉续接）严格沿用首轮冻结文本，避免前缀变动打碎缓存与思考块
    const frozen = await this.frozenSystemPrompt(sessionId);
    const systemPrompt = frozen ?? (await cfg.systemPromptFor?.(sessionId)) ?? cfg.systemPrompt;
    const tools = await cfg.tools(sessionId);
    await this.recordContext(sessionId, {
      type: 'context_opened',
      evidence: 'requested',
      at: this.iso(),
      systemPrompt,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      builtins: [
        ...(sandbox !== undefined
          ? [sandbox.commands === false ? '沙盒：读写搜索（无命令行）' : '沙盒：读写搜索 + 命令行']
          : []),
        ...(cfg.webSearch === true ? ['联网搜索 + 网页抓取'] : []),
      ],
      subagents: [],
    });
    const conv = selected.adapter.open({
      ...(selected.model !== undefined ? { model: selected.model } : {}),
      ...(selected.effort !== undefined ? { effort: selected.effort } : {}),
      systemPrompt,
      tools: tools.map((t) => this.logged(sessionId, t)),
      session: { id: sessionId, kind },
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(cfg.webSearch === true ? { webSearch: true } : {}),
      ...resumeState,
    });
    conv.listen?.({
      side: (ev) => {
        const live = this.live.get(sessionId);
        if (live?.conversation !== conv) return;
        this.onEvent(sessionId, live, ev).catch((e: unknown) => {
          console.error(`会话 ${sessionId} 记旁边的事失败：`, e);
        });
      },
      unprompted: (events) => {
        const live = this.live.get(sessionId);
        if (live?.conversation !== conv) return;
        live.queue.unshift({ events, resolve: () => undefined });
        if (!live.running) void this.drain(sessionId, live);
      },
    });
    return conv;
  }

  private async recordContext(sessionId: string, rec: ContextOpened): Promise<void> {
    const last = (await this.records(sessionId))
      .map((r) => r.record)
      .filter((r): r is ContextOpened => r.type === 'context_opened')
      .at(-1);
    const same = (r: ContextOpened) => JSON.stringify({ ...r, at: '' });
    if (last !== undefined && same(last) === same(rec)) return;
    await this.append(sessionId, rec);
  }

  /**
   * 从哪接上：
   * 1. 优先用本会话自身的最新 model_session；
   * 2. 若本会话刚从母串热分叉（尚无自身 model_session），且分叉点位于母串最新对话末尾（母串在 forkLine 之后没有新增问答），
   *    直接以 `{ resumeToken: 母串token, fork: true }` 无损热分叉（保前缀缓存与思考块）；
   *    若分叉点在母串历史中段，则不复用末尾 token（避免串入分叉点之后的未来轮次），改由 switchedContext 按原坐标重建前缀。
   */
  private async resumeFrom(
    sessionId: string,
    selected: SelectedModel,
    inputLine: number,
  ): Promise<{ resumeToken?: string; fork?: true }> {
    const records = (await this.records(sessionId)).filter((r) => r.line < inputLine);
    const ownResume = records
      .map((r) => r.record)
      .filter((r) => r.type === 'model_session')
      .at(-1);
    if (
      ownResume?.type === 'model_session' &&
      ownResume.adapter === selected.adapter.name &&
      ownResume.connection === selected.connection
    ) {
      const before = this.opts.forkResumeBefore;
      const inherited = before !== undefined && Date.parse(ownResume.at) < Date.parse(before);
      return { resumeToken: ownResume.token, ...(inherited ? { fork: true as const } : {}) };
    }
    if (ownResume === undefined) {
      const opened = records[0]?.record;
      const fork = opened?.type === 'session_opened' ? opened.forkedFrom : undefined;
      if (fork !== undefined) {
        const parentRecs = await this.records(fork.sessionId).catch(() => []);
        const hasLaterTurns = parentRecs.some(
          (r) =>
            r.line > fork.line &&
            (r.record.type === 'user_message' || r.record.type === 'assistant_message'),
        );
        if (!hasLaterTurns) {
          const parentResume = parentRecs
            .filter((r) => r.line <= fork.line)
            .map((r) => r.record)
            .filter((r) => r.type === 'model_session')
            .at(-1);
          if (
            parentResume?.type === 'model_session' &&
            parentResume.adapter === selected.adapter.name &&
            parentResume.connection === selected.connection
          ) {
            return { resumeToken: parentResume.token, fork: true };
          }
        }
      }
    }
    return {};
  }

  broadcast(e: ServerEvent): void {
    this.emit(e);
  }

  private logged(sessionId: string, t: ToolSpec): ToolSpec {
    return {
      ...t,
      run: async (args) => {
        let r: Awaited<ReturnType<ToolSpec['run']>>;
        try {
          r = await t.run(args);
        } catch (err) {
          r = {
            text: `工具出错：${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
        await this.append(sessionId, {
          type: 'tool_call',
          at: this.iso(),
          name: t.name,
          args,
          result: r.text,
          isError: r.isError === true,
        });
        return r;
      },
    };
  }

  private ensureLive(sessionId: string): Promise<Live> {
    const existing = this.live.get(sessionId);
    if (existing) return Promise.resolve(existing);
    let loading = this.loading.get(sessionId);
    if (!loading) {
      loading = (async () => {
        const opened = await this.opened(sessionId);
        const log = await SessionLog.open(this.opts.dataDir.sessionPath(sessionId));
        const live = newLive(log, opened.kind);
        this.live.set(sessionId, live);
        return live;
      })().finally(() => this.loading.delete(sessionId));
      this.loading.set(sessionId, loading);
    }
    return loading;
  }

  private async append(sessionId: string, record: LogRecord): Promise<number> {
    const live = this.live.get(sessionId);
    if (!live) throw new Error(`会话未打开：${sessionId}`);
    const line = await live.log.append(record);
    this.opts.index.add(sessionId, line, record);
    this.emit({ type: 'record', sessionId, line, record });
    return line;
  }

  private emit(e: ServerEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  private iso(): string {
    return new Date().toISOString();
  }
}

function sandboxKey(sandbox: SandboxSpec | undefined): string {
  if (sandbox === undefined) return 'none';
  const paths = (entries: { name: string; path: string }[]) =>
    entries
      .map((entry) => [entry.name, entry.path] as const)
      .sort(([an, ap], [bn, bp]) => an.localeCompare(bn) || ap.localeCompare(bp));
  return JSON.stringify({
    workdir: sandbox.workdir,
    readOnly: paths(sandbox.readOnly),
    writable: paths(sandbox.writable ?? []),
    network: sandbox.network,
    commands: sandbox.commands !== false,
    denyRead: [...new Set(sandbox.denyRead ?? [])].sort(),
  });
}

function newLive(log: SessionLog, kind: ConversationKind): Live {
  return {
    log,
    kind,
    conversation: undefined,
    queue: [],
    running: false,
    idle: [],
  };
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${String(m)} 分钟`;
  const h = ms / 3_600_000;
  if (h < 48) return `${String(Math.round(h))} 小时`;
  return `${String(Math.round(h / 24))} 天`;
}

export function activityText(tool: string): string {
  const ours = tool.startsWith('mcp__') ? tool.slice(tool.lastIndexOf('__') + 2) : tool;
  switch (ours) {
    case 'Read':
      return '正在读文件或验图';
    case 'Glob':
    case 'Grep':
      return '正在检索文件';
    case 'Bash':
      return '正在运行验算或绘图脚本';
    case 'Write':
    case 'Edit':
      return '正在写沙盒脚本或草稿';
    case 'WebSearch':
      return '正在网上搜索';
    case 'WebFetch':
      return '正在读网页';
    case 'read_slice':
      return '正在读过往讨论切片';
    case 'route_note':
      return '正在记路线路标';
    case 'update_instructions':
      return '正在更新持久说明';
    case 'set_title':
      return '正在更新标题';
    case 'materials_index':
    case 'read_material':
    case 'search_materials':
      return '正在查阅资料';
    default:
      return '正在用工具';
  }
}

function summary(o: SessionOpened): SessionSummary {
  return {
    sessionId: o.sessionId,
    kind: o.kind,
    title: o.title,
    openedAt: o.at,
    ...(o.parent !== undefined ? { parent: o.parent, projectId: o.parent } : {}),
    ...(o.page !== undefined ? { page: o.page } : {}),
    ...(o.spawnedFrom !== undefined ? { spawnedFrom: o.spawnedFrom } : {}),
    ...(o.forkedFrom !== undefined ? { forkedFrom: o.forkedFrom } : {}),
    ...(o.engLogOrigin !== undefined ? { engLogOrigin: o.engLogOrigin } : {}),
  };
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getUTCFullYear())}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}
