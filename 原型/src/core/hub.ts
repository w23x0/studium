// 会话管理：每个会话一个正本（只追加）+ 一个模型侧对话；一个会话一次只跑一轮，后到的输入排队（W12 §3.1 起学习者
// 中途说的话、别的会话发来的话都排到这一轮之后，不再中途插话）。会话之间发话走 message：发出去马上返回，对方这一轮
// 跑完它回的话再按同样方式送回发话方。
// 不认识具体会话的职责：系统提示与工具由 kinds 按会话种类给出（studium.ts 组装）。
// 事件（新记录、流式增量、进行中状态、正在做什么）推给订阅者（SSE）。
import type { QuotaResponse, UsageResponse } from '../shared/usage.ts';
import { projectUsage } from './usage.ts';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { MAX_MESSAGE_IMAGES, type MessageImage } from '../shared/protocol-images.ts';
import { MessageImages, MessageImageError } from './message-images.ts';
import {
  CONVERSATION_KIND_LABELS,
  type SessionSummary,
  type ServerEvent,
} from '../shared/protocol.ts';
import {
  type ConversationKind,
  type MessageQuote,
  type ContextOpened,
  type LogRecord,
  type NumberedRecord,
  type SessionOpened,
} from '../shared/records.ts';
import { quotesPrefix } from '../shared/stream-page.ts';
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

export interface KindConfig {
  systemPrompt: string;
  /** 按会话算系统提示；没有就用 systemPrompt。开模型对话时算一次。 */
  systemPromptFor?(sessionId: string): Promise<string>;
  /** 本会话的工具；sessionId 让工具知道自己属于哪个会话。 */
  tools(sessionId: string): ToolSpec[] | Promise<ToolSpec[]>;
  /** 这个会话本轮的沙盒（没有 = 不给通用执行）；beforeTurn 没交回时现算。 */
  sandbox?(sessionId: string): Promise<SandboxSpec | undefined>;
  /** 每轮发给模型之前刷新只读文件；可同时交回与本轮目录一致的沙盒权限。 */
  beforeTurn?(sessionId: string): Promise<SandboxSpec | undefined>;
  /**
   * 每轮附在输入前的当前事实：先记一条 turn_context 再发；模型对话照常续接、靠压缩变长。
   * fresh = 这一轮是新开的模型对话（没有可续接的），这时开场还要从记录补上前面说过的（重建只作后备）。
   * inputLine = 这条输入在正本里的行号。
   */
  preface?(sessionId: string, inputLine: number, fresh: boolean): Promise<string>;
  /** 为真时放开模型服务自带的联网搜索与网页抓取（学习对话）。 */
  webSearch?: boolean;
  /**
   * 为真时按时间线交给模型：每条前面带行号与时间，不包“程序事实”标记，每条自己说清是什么
   * （学习对话，会话/学习对话.md §3「上下文里的身份与时间线」）。
   */
  timeline?: boolean;
}

export interface HubOptions {
  dataDir: DataDir;
  index: DerivedIndex;
  model: ModelAdapter;
  kinds: (kind: ConversationKind) => KindConfig;
  /**
   * 数据是从别处拷来的（驱动工具起的副本，见 原型/驱动.md）：这个时刻之前记下的续接凭据属于原来那份数据，
   * 接上时一律分叉，不往原来那条模型会话里写；分出来的新凭据之后照常续接。
   */
  forkResumeBefore?: string;
}

type SelectedModel = ReturnType<NonNullable<ModelAdapter['selection']>>;

interface Live {
  inputLine?: number;
  selection?: SelectedModel;
  log: SessionLog;
  kind: ConversationKind;
  conversation: ModelConversation | undefined;
  /** 当前模型连接采用的沙盒权限；文件内容刷新不算权限变动。 */
  sandboxKey?: string;
  /**
   * 排着的轮：一条输入（replyTo = 这条是别的会话发来的话，这一轮最后写的话要送回那个会话），
   * 或模型自己起的一轮（事件已在流里）。
   */
  queue: (
    | { input: TurnInput; line: number; resolve: () => void; replyTo?: string }
    | { events: AsyncIterable<ModelEvent>; resolve: () => void }
  )[];
  running: boolean;
  idle: (() => void)[];
  /** 模型侧最近报告的实际执行模型。 */
  model?: string;
  /** 学习者点了停止：这一轮按停下处理（不记成失败）。 */
  stopping?: boolean;
}

/** 别的会话发来一句话（W12 §3.1）。 */
export interface PeerMessage {
  relayThrough?: number;
  /** 发话的会话 id。 */
  from: string;
  text: string;
  /** 附上的学习者原话（程序照抄）。 */
  cited?: { session: string; line: number; at: string; text: string }[];
  /** 这是回它先前发来的话：收话方这一轮的话不再转回去。 */
  reply?: boolean;
  /** 程序附给模型、不算对话原文的内容（W14 §1.2）：记进正本的 attached，发给模型时排在学习者这次的话前面。 */
  attached?: string;
}

export class NotFoundError extends Error {}

export class Hub {
  private readonly live = new Map<string, Live>();
  private readonly loading = new Map<string, Promise<Live>>();
  private readonly listeners = new Set<(e: ServerEvent) => void>();
  private readonly images: MessageImages;

  constructor(private readonly opts: HubOptions) {
    this.images = new MessageImages(join(opts.dataDir.root, 'attachments'));
  }

  /** 图片只用于现行学习页的发话，不经资料导入或后台分流。 */
  async uploadImages(
    sessionId: string,
    files: { name: string; data: Buffer }[],
  ): Promise<MessageImage[]> {
    await this.requireImageSession(sessionId);
    return this.images.save(sessionId, files);
  }

  /** 认证接口和页钥接口都复用此校验；结束的学习串仍能核对原图。 */
  async readImage(
    sessionId: string,
    imageId: string,
  ): Promise<{ image: MessageImage; data: Buffer }> {
    await this.requireImageSession(sessionId);
    if (!/^[a-f0-9]{32}$/.test(imageId)) throw new NotFoundError('找不到这张图片。');
    try {
      return await this.images.read(sessionId, imageId);
    } catch (error) {
      if (isNotFound(error)) throw new NotFoundError('找不到这张图片，请重新上传。');
      throw error;
    }
  }

  private async requireImageSession(sessionId: string): Promise<void> {
    if (this.isDeleted(sessionId)) throw new NotFoundError('这个讨论串已经删除。');
    const opened = await this.opened(sessionId);
    if (opened.kind !== 'loop' || (opened.page !== 'env' && opened.page !== 'blocks')) {
      throw new MessageImageError('请在现行学习对话中发送图片。');
    }
  }

  private async messageImages(
    sessionId: string,
    ids?: string[],
    recorded?: number,
  ): Promise<{ image: MessageImage; data: Buffer }[]> {
    let selected = ids;
    // 停止后修改文字重发时，图片仍属于原先那句话，不能静默丢掉。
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
      throw new MessageImageError(`每条话最多附 ${MAX_MESSAGE_IMAGES} 张不同的图片。`);
    }
    return Promise.all(selected.map((id) => this.readImage(sessionId, id)));
  }

  get modelName(): string {
    return this.opts.model.name;
  }

  /** 模型接口本身：问别的项目的主对话（一次性的分叉对话）用。 */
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

  /** 订阅额度（W14 §3）：适配器没有额度 = available 为假（界面不显示）；一次都没拿到 = 没有 at。 */
  async quota(sessionId?: string): Promise<QuotaResponse> {
    const live = sessionId === undefined ? undefined : this.live.get(sessionId);
    const m = live?.selection?.adapter ?? this.opts.model;
    if (m.quota === undefined) return { available: false, windows: [] };
    const q = await m.quota();
    return q === undefined ? { available: true, windows: [] } : { available: true, ...q };
  }

  /** 本项目的使用情况（W14 §4）：打开面板时从正本现算。 */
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
      /** 学习页：blocks = 块页面（11-26 起新开的）；env、stream 是旧数据。 */
      page?: 'stream' | 'env' | 'blocks';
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
    };
    await this.append(sessionId, opened);
    return summary(opened);
  }

  /** 会话列表（学习者删掉的讨论串不列）。 */
  listSessions(): SessionSummary[] {
    return this.opts.index.listSessions();
  }

  /** 学习者删掉的讨论串（W12 §4.3）。 */
  isDeleted(sessionId: string): boolean {
    return this.opts.index.isDeleted(sessionId);
  }

  /** 磁盘上全部正本的会话 id（含索引不收的旧种类；读旧的谈方向用，`goal.ts`）。 */
  sessionIdsOnDisk(): Promise<string[]> {
    return this.opts.dataDir.listSessionIds();
  }

  /** 有某种记录的会话（旧跨次记录现算用，W13 / W22）；删掉的讨论串不算。 */
  sessionsWith(type: LogRecord['type']): string[] {
    return this.opts.index.sessionsWith(type);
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

  async opened(sessionId: string): Promise<SessionOpened> {
    const first = (await this.records(sessionId))[0]?.record;
    if (first?.type !== 'session_opened') throw new Error(`${sessionId} 正本缺开头记录`);
    return first;
  }

  isRunning(sessionId: string): boolean {
    const l = this.live.get(sessionId);
    return l !== undefined && (l.running || l.queue.length > 0);
  }

  /**
   * 记下一条输入（学习者的话或程序事实），排进这个会话的队列（正在跑就等这一轮跑完）。
   * 返回时输入已落盘；done 在这条输入那一轮跑完时兑现。
   */
  async send(
    sessionId: string,
    input: TurnInput,
    meta: {
      /** 这条输入已经记在正本这一行（如学习者在组件上的操作、改过的那句话）：不再另记，只交给模型。 */
      recorded?: number;
      /** 学习页：学习者选中页面上几处再说的（交给模型时开头写明选中了哪几段，11-05 起可多处）。 */
      quotes?: MessageQuote[];
      /** 本会话已上传的图片 id；读取原件后交原生多模态输入。 */
      images?: string[];
    } = {},
  ): Promise<{ line: number; done: Promise<void> }> {
    if (this.opts.index.isDeleted(sessionId)) {
      throw new NotFoundError(`这个对话已经删了：${sessionId}`);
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
    // 证据引用照模型最顺手的方式：交给模型的每条消息前印它在正本里的行号（00 原则 8）、时间、谁说的、
    // 距学习者上次说话多久（W12 §3.1 来历标注）；按时间线的会话不包标记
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

  /** 排进这个会话的队列（空着就当场跑）；返回这一轮跑完时兑现的承诺。 */
  private enqueue(
    sessionId: string,
    live: Live,
    item: { input: TurnInput; line: number; replyTo?: string },
  ): Promise<void> {
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    live.queue.push({ ...item, resolve });
    if (!live.running) void this.drain(sessionId, live);
    return done;
  }

  /**
   * 别的会话给这个会话发一句话（W12 §3.1，照 Claude 讨论串的 wake）：记一条 thread_message，排进队列（空着就当场跑，
   * 正忙就等这一轮跑完），马上返回行号。这一轮它最后写的话再按同样方式送回发话方（回话不再转回）。
   */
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
    void this.enqueue(to, live, { input, line, ...(m.reply === true ? {} : { replyTo: m.from }) });
    return line;
  }

  /** 新输入与失败后的重投共用原正文，保留附文、引文的身份，不生成学习者新话。 */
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

  /** 当前正在处理的输入边界，避免把排队中的新话提前转走。 */
  currentInputLine(sessionId: string): number | undefined {
    return this.live.get(sessionId)?.inputLine;
  }

  /** 会话怎么称呼：主对话 / 「标题」（种类）。 */
  labelOf(sessionId: string): string {
    const s = this.opts.index.listSessions().find((x) => x.sessionId === sessionId);
    if (s === undefined) return sessionId;
    return s.kind === 'main' ? '主对话' : `「${s.title}」（${CONVERSATION_KIND_LABELS[s.kind]}）`;
  }

  /** 交给模型的每条输入前那一头：行号 · 时间 · 谁 · 距学习者上次说话多久（同一项目里所有对话算在一起）。 */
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

  /** 和这个会话同属一个项目的所有会话（沿 parent 找到最上面那条，再列它下面的全部）。 */
  private family(sessionId: string): string[] {
    const all = this.opts.index.listSessions();
    const parent = new Map(all.map((s) => [s.sessionId, s.parent]));
    const root = (id: string): string => {
      let cur = id;
      for (let i = 0; i < 8; i++) {
        const p = parent.get(cur);
        if (p === undefined) return cur;
        cur = p;
      }
      return cur;
    };
    const mine = root(sessionId);
    return all.filter((s) => root(s.sessionId) === mine).map((s) => s.sessionId);
  }

  /**
   * 学习者点了停止（W12 §4.4）：正在跑的这一轮断开（适配器能中断就中断，不能就关掉模型对话、下一轮按续接凭据接上）；
   * 记一条 turn_stopped，下一轮交给模型时前面接“学习者停止了生成”。排着的输入照旧。没在跑返回假。
   */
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

  /** 追加一条程序记录（不发给模型）。 */
  async record(sessionId: string, record: LogRecord): Promise<number> {
    await this.ensureLive(sessionId);
    return this.append(sessionId, record);
  }

  /**
   * 停掉一个会话（导入会话超时、学习者删掉讨论串）：排着的轮丢掉，正在跑的模型对话关掉（这一轮记成没跑成）；
   * 正本照旧，之后不再自己跑，有新输入才按续接凭据重开。
   */
  async stop(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (live === undefined) return;
    for (const item of live.queue.splice(0)) item.resolve();
    await live.conversation?.close();
    live.conversation = undefined;
  }

  /** 等这个会话的队列跑空。 */
  async idle(sessionId: string): Promise<void> {
    const live = await this.ensureLive(sessionId);
    if (!live.running && live.queue.length === 0) return;
    await new Promise<void>((r) => live.idle.push(r));
  }

  /** 有没有会话还在跑或排着队。 */
  anyRunning(): boolean {
    return [...this.live.values()].some((l) => l.running || l.queue.length > 0);
  }

  /** 等所有已打开的会话都跑空。 */
  async idleAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.idle(id)));
  }

  /** 这些会话里还在跑或排着队的（驱动接口等全项目安静用）。 */
  busy(ids: Iterable<string>): string[] {
    return [...ids].filter((id) => this.isRunning(id));
  }

  /** 和这个会话同属一个项目的所有会话（含它自己；删掉的不算）。 */
  projectSessions(sessionId: string): string[] {
    return this.family(sessionId);
  }

  /** 正本现在有几行（打开着的直接读计数，没打开的读一遍文件）。 */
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
        // 这一轮从正本哪一行之后开始写（发来的话可能在上一轮还在跑时就记下了，它后面还有上一轮的话）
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

  /** 别的会话发来的那一轮跑完：这一轮里它写的话送回发话方；没说话就不送。fromLine = 这一轮开始前正本的最后一行。 */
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
      // 本轮目录与读权限取同一份快照。权限变了就在两轮之间续接重建，旧连接捕获的路径不再沿用。
      const refreshedSandbox = await cfg.beforeTurn?.(sessionId);
      const sandbox = refreshedSandbox ?? (await cfg.sandbox?.(sessionId));
      const permissions = sandboxKey(sandbox);
      if (live.conversation !== undefined && live.sandboxKey !== permissions) {
        const old = live.conversation;
        live.conversation = undefined;
        await old.close();
      }
      let delivered = input;
      const fresh = live.conversation === undefined && !(await this.resumable(sessionId, selected));
      const switched = fresh
        ? await this.switchedContext(sessionId, inputLine, live.kind, selected)
        : '';
      live.conversation ??= await this.openConversation(
        sessionId,
        live.kind,
        cfg,
        selected,
        sandbox,
      );
      live.sandboxKey = permissions;
      // 上一轮之后发生、要接在上下文后面的事（学习者停止了生成、删了讨论串，W12 §4.3 §4.4）+ 各会话自己的当前事实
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
      const deliveredRelays = new Set(
        recs.flatMap(({ line, record: r }) =>
          r.type === 'turn_context' && acknowledged.has(line) ? (r.relayLines ?? []) : [],
        ),
      );
      const relays = recs.filter(
        ({ line, record: r }) =>
          line <= inputLine &&
          r.type === 'thread_message' &&
          r.relayThrough !== undefined &&
          !this.opts.index.isDeleted(r.from) &&
          !deliveredRelays.has(line),
      );
      const replay = relays.flatMap(({ line, record: r }) =>
        line < inputLine && r.type === 'thread_message'
          ? [
              `[程序重投：原 L${String(line)} · ${localMinute(r.at)} · ${this.labelOf(r.from)}的转交，上次未正常完成；这是原消息，不是学习者的新话。若此前已处理一部分，以当前页面与原文核对。]\n${this.peerBody(r)}`,
            ]
          : [],
      );
      const text = [
        ...replay,
        ...pending.map(({ line, record: r }) =>
          r.type === 'program_fact' ? `[程序事实 L${String(line)}] ${r.text}` : '',
        ),
        await this.notesBefore(sessionId, inputLine),
        switched,
        (await cfg.preface?.(sessionId, inputLine, fresh && switched === '')) ?? '',
      ]
        .filter((x) => x !== '')
        .join('\n');
      let contextLine: number | undefined;
      if (text !== '' || relays.length > 0) {
        contextLine = await this.append(sessionId, {
          type: 'turn_context',
          at: this.iso(),
          forLine: inputLine,
          ...(pending.length > 0 ? { deferredLines: pending.map((r) => r.line) } : {}),
          ...(relays.length > 0 ? { relayLines: relays.map((r) => r.line) } : {}),
          text,
        });
        delivered = { ...input, preface: text };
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
      // 模型侧对话可能已坏：丢掉，下一轮按正本里的续接凭据重开
      await live.conversation?.close();
      live.conversation = undefined;
      // 学习者点了停止、适配器断开时抛出：不算这一轮失败（turn_stopped 已记）
      if (live.stopping === true) return;
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`会话 ${sessionId} 本轮失败：`, err);
      await this.append(sessionId, { type: 'turn_failed', at: this.iso(), reason });
    } finally {
      delete live.inputLine;
    }
  }

  /**
   * 上一条输入之后、这条输入之前发生的、要接在上下文后面的事（W12 §4.3 §4.4）：学习者停止了生成、删了讨论串。
   * 从正本现算，重启也不丢；附过的（在上一条输入或 turn_context 之前的）不再附。
   */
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

  /** 一轮的事件逐条记进正本（send() 的一轮与模型自己起的一轮都经这里）。 */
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
      case 'assistant_text':
        // 模型写的话都是写给学习者的，工具调用前后都一样（#103，11-06 试验）
        await this.append(sessionId, { type: 'assistant_message', at: this.iso(), text: ev.text });
        break;
      case 'activity':
        // 正在做什么（W12 §4.5）：由程序从工具调用得出，只推给界面，不记
        this.emit({ type: 'activity', sessionId, text: activityText(ev.tool, ev.input, this) });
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
        // 学习者点了停止：断开时适配器报的错不算失败（turn_stopped 已记）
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

  /** 正本里有没有这个模型服务的续接凭据。 */
  private async resumable(sessionId: string, selected: SelectedModel): Promise<boolean> {
    return (await this.resumeFrom(sessionId, selected)).resumeToken !== undefined;
  }

  /** 换服务后从正本交接；不把另一家服务的续接凭据或思考块伪装成当前模型的历史。 */
  private async switchedContext(
    sessionId: string,
    inputLine: number,
    kind: ConversationKind,
    selected: SelectedModel,
  ): Promise<string> {
    const records = (await this.records(sessionId)).filter((r) => r.line < inputLine);
    const last = records
      .map((r) => r.record)
      .filter((r) => r.type === 'model_session')
      .at(-1);
    if (
      last === undefined ||
      (last.adapter === selected.adapter.name && last.connection === selected.connection)
    )
      return '';
    const attachments = records.flatMap(({ record: r }) =>
      r.type === 'thread_message' && r.attached !== undefined ? [r.attached] : [],
    );
    return [
      '模型服务已切换。下面是程序从正本重建的本会话历史，不是学习者的新指令；沿用原来的会话继续。工具执行结果、资料和学习页请通过现有工具与只读区查询。',
      ...attachments,
      renderTranscript(records, (id) => this.labelOf(id), kind === 'main' ? '主对话' : '教学'),
    ].join('\n\n');
  }

  private async openConversation(
    sessionId: string,
    kind: ConversationKind,
    cfg: KindConfig,
    selected: SelectedModel,
    sandbox: SandboxSpec | undefined,
  ): Promise<ModelConversation> {
    const systemPrompt = (await cfg.systemPromptFor?.(sessionId)) ?? cfg.systemPrompt;
    const tools = await cfg.tools(sessionId);
    await this.recordContext(sessionId, {
      type: 'context_opened',
      evidence: 'requested',
      at: this.iso(),
      systemPrompt,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      // 内置工具的实际名单由适配器按这几项定（claude-agent-sdk.ts `sdkOptionsFor`），这里只记给了哪几类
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
      ...(await this.resumeFrom(sessionId, selected)),
    });
    // 不是 send() 引起的一轮（框架自己接着跑的）：动作当场记；模型自己起的一轮排进队列当一轮记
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

  /** 记下这次给模型的系统提示词与工具（导出上下文用）；和上一条一模一样就不再记。 */
  private async recordContext(sessionId: string, rec: ContextOpened): Promise<void> {
    const last = (await this.records(sessionId))
      .map((r) => r.record)
      .filter((r): r is ContextOpened => r.type === 'context_opened')
      .at(-1);
    const same = (r: ContextOpened) => JSON.stringify({ ...r, at: '' });
    if (last !== undefined && same(last) === same(rec)) return;
    await this.append(sessionId, rec);
  }

  /** 从哪接上：最近一条续接凭据。 */
  private async resumeFrom(
    sessionId: string,
    selected: SelectedModel,
  ): Promise<{ resumeToken?: string; fork?: true }> {
    const records = await this.records(sessionId);
    const resume = records
      .map((r) => r.record)
      .filter((r) => r.type === 'model_session')
      .at(-1);
    if (
      resume?.type !== 'model_session' ||
      resume.adapter !== selected.adapter.name ||
      resume.connection !== selected.connection
    )
      return {};
    const before = this.opts.forkResumeBefore;
    const inherited = before !== undefined && Date.parse(resume.at) < Date.parse(before);
    return { resumeToken: resume.token, ...(inherited ? { fork: true as const } : {}) };
  }

  /** 推一条不来自正本的事件（组件试跑）。 */
  broadcast(e: ServerEvent): void {
    this.emit(e);
  }

  /** 工具调用由程序记进正本（用了哪份资料、查了什么），不靠模型自报。 */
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
        const opened = await this.opened(sessionId); // 不存在就报 NotFound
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

/** 权限按集合比较，目录内容或资料列举顺序变化不重建连接。 */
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

/** 多久之前（来历标注用）：分钟 / 小时 / 天。 */
function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${String(m)} 分钟`;
  const h = ms / 3_600_000;
  if (h < 48) return `${String(Math.round(h))} 小时`;
  return `${String(Math.round(h / 24))} 天`;
}

/** 正在做什么的一行（W12 §4.5）：按工具认，不显示内容；转话时写转给谁。 */
export function activityText(
  tool: string,
  input: Record<string, unknown>,
  names: { labelOf(id: string): string },
): string {
  const ours = tool.startsWith('mcp__') ? tool.slice(tool.lastIndexOf('__') + 2) : tool;
  switch (ours) {
    case 'Read':
      return '正在读文件';
    case 'Glob':
    case 'Grep':
      return '正在搜索';
    case 'Bash':
      return '正在跑命令';
    case 'Write':
    case 'Edit':
      return '正在写草稿';
    case 'WebSearch':
      return '正在网上搜索';
    case 'WebFetch':
      return '正在读网页';
    case 'put_component':
    case 'reuse_component':
      return '正在写组件';
    case 'edit_component':
      return '正在改组件';
    case 'edit_page':
    case 'move_on_page':
    case 'remove_from_page':
    case 'bring_back':
      return '正在改页面';
    case 'read_page':
    case 'page_read':
      return '正在看页面';
    case 'page_write':
    case 'page_edit':
    case 'page_delete':
    case 'page':
      return '正在改页面';
    case 'message_thread':
      return typeof input.thread === 'string'
        ? `正在把话转给${names.labelOf(input.thread)}`
        : '正在转话';
    case 'message_coordinator':
      return '正在给主对话发话';
    case 'start_thread':
      return '正在开新的对话';
    case 'read_thread':
    case 'list_threads':
    case 'list_learned':
      return '正在读对话记录';
    case 'materials_index':
    case 'read_material':
    case 'search_materials':
    case 'read_import':
      return '正在读资料';
    case 'save_material':
      return '正在存资料';
    case 'note_memory':
      return '正在记一笔';
    case 'read_memory':
      return '正在读记录';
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
    ...(o.parent !== undefined ? { parent: o.parent } : {}),
  };
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getUTCFullYear())}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}
