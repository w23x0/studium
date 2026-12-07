// 会话正本（JSONL）里每一行的形状。正本只追加、永不改写：行号就是引用地址（等于文件行号）。
// 加新类型只能加，不改旧类型的字段含义。磁盘上还有早就不再产生的类型（旧数据，文件不动）：读到不认识的类型跳过，不报错。
import type { TokenParts } from './usage.ts';
import type { MessageImage } from './protocol-images.ts';

/**
 * main 项目确定性容器账本（2026-12-07 起不再作为 AI 会话运行；旧历史聊天只读保留）
 * loop 通用学习讨论串（唯一前台交互会话）
 * import 后台资料导入处理
 */
export const CONVERSATION_KINDS = ['main', 'loop', 'import'] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

/** 派生来源指针（UI 拆新串或热分叉）。 */
export interface LineagePointer {
  sessionId: string;
  line: number;
  /** 拆新串时附带的选中文本片段（可选）。 */
  excerpt?: string;
}

/** 从外部工程日志条目一键开串时的来源引用。 */
export interface EngineeringLogOrigin {
  dirId: string;
  dirName: string;
  line: number;
}

export interface SessionOpened {
  type: 'session_opened';
  at: string;
  sessionId: string;
  kind: ConversationKind;
  title: string;
  /** 所属项目 id（`main` 容器账本 id）；随手快问串初建时为空，事后可经 `thread_assigned` 归入项目。 */
  parent?: string;
  /** 旧数据：挂在主对话的哪一行下。 */
  anchorLine?: number;
  /** `linear` = 2026-12-07 起的单栏通用学习串；旧值（`blocks`/`env`/`stream`/缺省）只读显示历史。 */
  page?: 'stream' | 'env' | 'blocks' | 'linear';
  /** UI 拆新串（`spawn`）：新起干净上下文并直附母串路标与拆出点双边切片。 */
  spawnedFrom?: LineagePointer;
  /**
   * UI 热分叉（`fork`）：克隆截至 `sessionId:L<line>` 的上下文；
   * 本文件绝不复制重编前 `line` 行，共享前缀统一保留母串坐标，冷却提炼水位线从本文件自身行起算。
   */
  forkedFrom?: LineagePointer;
  /** 从项目绑定的 `engineering-log.jsonl` 某行一键开串。 */
  engLogOrigin?: EngineeringLogOrigin;
}

export interface UserMessage {
  type: 'user_message';
  at: string;
  text: string;
  /** 这次发话的图片原件引用；不自动进入项目资料。 */
  images?: MessageImage[];
  /** 学习者选中的几处，按选的先后。 */
  quotes?: MessageQuote[];
}

/** 学习者直接修改资料/外部学习记录的分类。 */
export interface MaterialClassification {
  type: 'material_classification';
  at: string;
  material: string;
  to: '资料' | '学过的';
  by: 'learner';
}

/** 学习者选中的页面上的一处。 */
export interface MessageQuote {
  line?: number;
  file?: string;
  block?: string;
  version?: number;
  text?: string;
  component?: string;
  before?: string;
  after?: string;
}

/** 当轮回复正文中内联引用的沙盒图片按轮冻结后的快照记录。 */
export interface SnapshotImage {
  /** 正文 Markdown 中写的原始相对路径（如 `plots/bode.png`）。 */
  path: string;
  /** 快照内容 SHA-256（存于 `<数据>/snapshots/<sha256>.<ext>`）。 */
  sha256: string;
  ext: string;
  mimeType: string;
  alt?: string;
}

export interface AssistantMessage {
  type: 'assistant_message';
  at: string;
  text: string;
  /** 本轮内联展示并按轮固化的沙盒定量图快照，防后续同名文件覆盖。 */
  snapshots?: SnapshotImage[];
}

/** 程序追加给模型的事实；不是学习者说的话。 */
export interface ProgramFact {
  deferred?: true;
  type: 'program_fact';
  at: string;
  text: string;
}

/** 模型调了我们的工具：程序记下调了什么、得到什么。 */
export interface ToolCall {
  type: 'tool_call';
  at: string;
  name: string;
  args: unknown;
  result: string;
  isError: boolean;
}

/** 沙盒里的一个动作（读 / 写 / 跑命令……），由程序当场记。 */
export interface SandboxAction {
  type: 'sandbox_action';
  at: string;
  actor: 'model';
  op: 'read' | 'write' | 'run' | 'search' | 'other';
  path?: string;
  command?: string;
  summary: string;
  ok: boolean;
  content?: string;
}

/** 模型适配层吐出的原始消息，逐条原样（含思考块）。 */
export interface ModelRaw {
  type: 'model_raw';
  at: string;
  adapter: string;
  payload: unknown;
}

/** 模型侧会话的续接凭据（如 Agent SDK 的 session_id）。 */
export interface ModelSession {
  connection?: string;
  type: 'model_session';
  at: string;
  adapter: string;
  token: string;
}

/** 核心请求适配器采用的系统提示词与工具快照（新串首轮冻结，续接沿用）。 */
export interface ContextOpened {
  evidence?: 'requested';
  type: 'context_opened';
  at: string;
  systemPrompt: string;
  tools: { name: string; description: string }[];
  builtins: string[];
  subagents: { name: string; description: string; prompt: string }[];
}

/** 模型侧报告的实际执行模型名（不是可变别名）。 */
export interface ModelUsed {
  connection?: string;
  selection?: { model?: string; effort?: string };
  type: 'model_used';
  at: string;
  adapter: string;
  model: string;
}

export interface TurnFailed {
  type: 'turn_failed';
  at: string;
  reason: string;
  notice?: string;
}

/** 旧数据：一次学习结束（历史只读兼容）。 */
export interface LoopEnded {
  type: 'loop_ended';
  at: string;
}

/**
 * 本轮随用户输入在上下文尾部追加的确定性事实（`turn_context`，严禁回改开场前缀）。
 * `deliveredContext` 为该轮正常跑完后的送达回执，连带固化水位线。
 */
export interface TurnContext {
  deliveredContext?: number;
  deferredLines?: number[];
  relayLines?: number[];
  /** 首轮开场底座（或热分叉继承母串开场底座）已就位标记。 */
  openingDelivered?: true;
  /** 本轮投递后已对齐的全局个人说明版本号。 */
  globalInstructionsRev?: number;
  /** 本轮投递后已对齐的本项目说明行号/版本号。 */
  projectInstructionsRev?: number;
  /** 快问串归入项目后的接入通知已送达标记。 */
  assignedProjectNotified?: string;
  /** 直接子串（严格 1 跳）路标水位线（childSessionId -> childLastRouteLine）。 */
  childRouteWatermarks?: Record<string, number>;
  /** 外部工程日志水位线（dirId -> lastLine）。 */
  engLogWatermarks?: Record<string, number>;
  type: 'turn_context';
  at: string;
  forLine: number;
  text: string;
}

/** 随手快问串事后归入某项目（原 sessionId 与行号保持不变）。 */
export interface ThreadAssigned {
  type: 'thread_assigned';
  at: string;
  projectId: string;
}

/** 本串私有的稀疏路线路标草稿（目标确立/转向、大步子节点走通、跳步欠账）。 */
export interface RouteNote {
  type: 'route_note';
  at: string;
  text: string;
  refLine?: number;
}

/** 讨论串内调工具修改全局或项目持久说明的回执（界面显眼回显并支持一键撤销）。 */
export interface InstructionsUpdated {
  type: 'instructions_updated';
  at: string;
  scope: 'global' | 'project';
  projectId?: string;
  rev: number;
  prevText: string;
  text: string;
  learnerLine: number;
  undone?: boolean;
  /** 当 undone === true 时，指向被撤销的那条原 instructions_updated 记录行号。 */
  undoneLine?: number;
}

/** 项目显式绑定的本机外部工程目录（记在项目账本里）。 */
export interface ProjectEngineeringDir {
  type: 'project_engineering_dir';
  at: string;
  op: 'add' | 'remove';
  id: string;
  name: string;
  path: string;
}

/** 后台自然冷却增量提炼在讨论串正本留下的水位线记录。 */
export interface MemoryTidied {
  type: 'memory_tidied';
  at: string;
  throughLine: number;
  outcome: 'updated' | 'noop';
  run: string;
  model?: string;
}

/** 旧数据：主对话开出一个讨论串。 */
export interface TaskOpened {
  type: 'task_opened';
  at: string;
  sessionId: string;
  kind: ConversationKind;
  title: string;
  anchorLine: number;
}

/** 项目名。开头名字不改，取最新一条。 */
export interface ProjectTitle {
  type: 'project_title';
  at: string;
  title: string;
  source: 'goal' | 'learner';
}

/** 旧数据：讨论串结束 / 重开（历史只读兼容）。 */
export interface ThreadClosed {
  type: 'thread_closed';
  at: string;
  by: 'main' | 'self' | 'learner';
  reason: string;
}

export interface ThreadReopened {
  type: 'thread_reopened';
  at: string;
  by: 'learner' | 'main';
  reason?: string;
}

/** 讨论串标题（开头那行不改，取最新一条）。 */
export interface ThreadTitle {
  type: 'thread_title';
  at: string;
  title: string;
}

export interface ProjectMaterial {
  type: 'project_material';
  at: string;
  op: 'add' | 'remove';
  material?: string;
}

export interface UploadRouted {
  type: 'upload_routed';
  at: string;
  upload: string;
  file: string;
  routedTo: '资料' | '学过的';
  by: 'model' | 'learner';
  reason?: string;
  owner?: '学习者' | '项目';
  material?: string;
  import?: string;
  problem?: string;
}

/** 项目说明（记在项目账本里，每次改动追加一版）。 */
export interface ProjectInstructions {
  type: 'project_instructions';
  at: string;
  text: string;
  by: 'learner' | 'main' | 'loop';
  forLine?: number;
  fromSession?: string;
}

export type LogRecord =
  | MaterialClassification
  | SessionOpened
  | UserMessage
  | AssistantMessage
  | ProgramFact
  | ToolCall
  | ModelRaw
  | ModelSession
  | ModelUsed
  | ContextOpened
  | SandboxAction
  | TurnFailed
  | LoopEnded
  | TurnContext
  | ThreadAssigned
  | RouteNote
  | InstructionsUpdated
  | ProjectEngineeringDir
  | MemoryTidied
  | TaskOpened
  | ProjectTitle
  | ThreadClosed
  | ThreadReopened
  | ThreadTitle
  | ProjectMaterial
  | UploadRouted
  | ProjectInstructions
  | ComponentAction
  | ComponentError
  | PageOps
  | PageApplied
  | ContextUsed
  | MaterialOwnerChanged
  | ProjectAsked
  | ThreadMessage
  | ThreadDeleted
  | TurnStopped
  | MessageEdited
  | MessageReaction;

/** 旧数据：跨会话消息。 */
export interface ThreadMessage {
  relayThrough?: number;
  type: 'thread_message';
  at: string;
  from: string;
  text: string;
  cited?: { session: string; line: number; at: string; text: string }[];
  reply?: true;
  attached?: string;
}

/** 学习者删除讨论串（记在项目账本或全局删除表里，原会话正本保留在磁盘）。 */
export interface ThreadDeleted {
  type: 'thread_deleted';
  at: string;
  session: string;
  title: string;
}

export interface TurnStopped {
  type: 'turn_stopped';
  at: string;
}

export interface MessageEdited {
  type: 'message_edited';
  at: string;
  line: number;
  text: string;
  by: 'learner' | 'model';
}

export interface MessageReaction {
  type: 'message_reaction';
  at: string;
  line: number;
  emoji: string;
}

export interface MaterialOwnerChanged {
  type: 'material_owner';
  at: string;
  material: string;
  owner: { kind: 'learner' } | { kind: 'project'; projects: string[] };
  by: 'model' | 'learner';
}

export interface ProjectAsked {
  type: 'project_asked';
  at: string;
  from: string;
  question: string;
  answer: string;
}

export interface ContextUsed {
  limit?: number;
  type: 'context_used';
  at: string;
  tokens: number;
  output: number;
  parts?: TokenParts;
}

export interface ComponentAction {
  type: 'component_action';
  at: string;
  component: string;
  text: string;
  awaited: boolean;
  state?: true;
}

export interface ComponentError {
  type: 'component_error';
  at: string;
  component: string;
  version: number;
  message: string;
}

// 旧块页面记录类型（仅做历史 JSONL 只读兼容保留）
export interface PagePos {
  parent: string;
  after: string | null;
}

export type PageOp =
  | ({
      op: 'insert';
      id: string;
      kind: 'md' | 'html' | 'image' | 'group' | 'learner';
      hash?: string;
      ext?: string;
      title?: string;
      collapsed?: true;
      layout?: 'row';
      from?: string;
      follow?: true;
    } & PagePos)
  | { op: 'content'; id: string; hash: string; ext?: string; kind?: 'md' | 'html' | 'image' }
  | ({ op: 'move'; id: string } & PagePos)
  | { op: 'remove'; id: string; into?: string }
  | { op: 'set'; id: string; title?: string; collapsed?: boolean; layout?: 'row' | 'column' }
  | { op: 'asset'; path: string; hash: string | null };

export interface PageOps {
  type: 'page_ops';
  at: string;
  by: 'model' | 'program';
  ops: PageOp[];
  compare?: true;
}

export interface PageApplied {
  type: 'page_applied';
  at: string;
  line: number;
  errors: string[];
  late?: true;
}

/** 带行号的记录；行号从 1 开始，等于 JSONL 文件里的行。 */
export interface NumberedRecord {
  line: number;
  record: LogRecord;
  /** 热分叉继承前缀时标明原始物理所属会话 id（不重编行号）。 */
  originSessionId?: string;
}
