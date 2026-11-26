// 核心与界面之间的 HTTP / SSE 协议。界面只认这里的类型，不碰核心实现。
import type { ConversationKind, NumberedRecord } from './records.ts';

export type * from './protocol-learned.ts';

export interface SessionSummary {
  sessionId: string;
  kind: ConversationKind;
  title: string;
  openedAt: string;
  /** 最近一条记录的时间（派生层算的；模型上下文等沿用）。 */
  lastAt?: string;
  /** 最近一次可见对话活动；界面的“最近”与“继续学习”按它排，不含后台维护。 */
  lastVisibleAt?: string;
  parent?: string;
  /** 派生层记下的状态：讨论串结束着；没有 = 开着。 */
  mark?: 'ended';
}

export interface ProjectResponse {
  mainSessionId: string;
}

export interface ProjectSummary {
  mainSessionId: string;
  title: string;
}

export interface ListProjectsResponse {
  projects: ProjectSummary[];
}

export interface ListSessionsResponse {
  sessions: SessionSummary[];
}

export interface RecordsResponse {
  records: NumberedRecord[];
  running: boolean;
}

// ───────────── 依据可见（批 1a）：界面读的数据，都是只读视图 ─────────────

/** 各类会话的日常叫法（外发披露、记录出处里给学习者看）。 */
export const CONVERSATION_KIND_LABELS: Record<ConversationKind, string> = {
  main: '项目主对话',
  loop: '学习对话',
  import: '导入处理',
};

// ───────────── 原文与出处（批 2a）：资料浏览、全文检索、资料出处 ─────────────

export interface NumberedLine {
  /** 行号：小节文件里的行，从 1 数；与 read_material 印的行号一致。 */
  n: number;
  text: string;
}

/** 一份项目资料（资料浏览的列表）。 */
export interface MaterialSummary {
  id: string;
  title: string;
  /** 正文文件数。 */
  sections: number;
  kind: MaterialKind;
  /** 来源：原路径 / URL / 仓库地址。 */
  source: string;
  /** 请求里带了 project 时：这份资料是不是该项目的。 */
  selected?: boolean;
}

export interface MaterialListResponse {
  materials: MaterialSummary[];
}

/** 资料文件清单里的一条（按路径排）。 */
export interface TocEntry {
  /** 编号（1、1.2、…）；习题 / 附注等按书里的写法。 */
  num: string;
  title: string;
  /** 文件，相对于资料的正文目录。 */
  file?: string;
  /** 所在目录（相对正文目录；顶层为空）。 */
  chapter: string;
}

export interface TocResponse {
  material: string;
  title: string;
  entries: TocEntry[];
}

export interface SectionResponse {
  material: string;
  materialTitle: string;
  file: string;
  /** 文件总行数。 */
  totalLines: number;
  /** 实际返回的行段（含两端）。 */
  from: number;
  to: number;
  lines: NumberedLine[];
}

export interface SearchHit {
  material: string;
  materialTitle: string;
  file: string;
  num: string;
  title: string;
  /** 命中段里第一个出现检索词的行。 */
  line: number;
  snippet: string;
}

export interface SourceSearchResponse {
  query: string;
  hits: SearchHit[];
  /** 命中的段落总数（hits 是排序后截断的前若干条）。 */
  total: number;
}

/** 回复里的一个资料出处，核对过：resolved 为假 = 资料 / 文件 / 行号对不上（原样给出，不编）。 */
export interface CitationView {
  raw: string;
  /** 在被解析文本里的起止位置。 */
  start: number;
  end: number;
  material: string;
  file: string;
  from: number;
  to: number;
  resolved: boolean;
  /** 对不上的原因。 */
  problem?: string;
  materialTitle?: string;
  /** 引到的那几行原文（超出文件末尾的截到末尾）。 */
  lines?: NumberedLine[];
}

export interface ResolveCitationsRequest {
  text: string;
}

export interface ResolveCitationsResponse {
  citations: CitationView[];
}

export interface ErrorResponse {
  error: string;
}

/** SSE 推给界面的事件。 */
export type ServerEvent =
  | { type: 'model_settings'; sessionId: string }
  | { type: 'record'; sessionId: string; line: number; record: NumberedRecord['record'] }
  | { type: 'delta'; sessionId: string; text: string }
  /** 正在流出来的思考概要（学习页过程记录，11-06）。 */
  | { type: 'thinking'; sessionId: string; text: string }
  /** 主模型正在写的工具参数（JSON 片段，接在同一个 id 的前一段后面；name 只在第一段）。不进正本。 */
  | { type: 'tool_input'; sessionId: string; id: string; name?: string; delta: string }
  | { type: 'running'; sessionId: string; running: boolean }
  /** 正在做什么（W12 §4.5）：程序从当前的工具调用得出的一行，不显示内容。 */
  | { type: 'activity'; sessionId: string; text: string }
  /** 学习对话交上的组件新一版先在学习者浏览器的隐藏小窗里试跑；sessionId = 学习对话。 */
  | {
      type: 'page_trial';
      sessionId: string;
      trialId: string;
      blocks: { id: string; html: string }[];
    };

export const API_PREFIX = '/api';

// ───────────── 项目资料（工单 W8；设计 docs/设计/记录/资料.md） ─────────────

/**
 * 资料的种类：pdf · 网页 · 字幕 · 代码仓库 · 联网查来的 · md / 纯文字 · 其他文件（图片、Word、PPT 等，W11：
 * 交导入会话处理）。
 */
export const MATERIAL_KINDS = ['pdf', 'web', 'subtitle', 'repo', 'search', 'md', 'file'] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export type MaterialStatus = '处理中' | '可用' | '部分可用' | '失败';

/** 每份资料的 source.json：md 正文 + 指回原件 + 固定版本 + 来源与日期；不存摘要、路线、标签。 */
export interface MaterialSource {
  id: string;
  title: string;
  kind: MaterialKind;
  /** 原路径 / URL / 仓库地址。 */
  origin: string;
  /** pdf：文件哈希；web / search：抓取时间；repo：提交号；md / subtitle：内容哈希。 */
  version: string;
  fetchedAt: string;
  converter?: string;
  status: MaterialStatus;
  /** 失败或有问题的地方，不伪装成可用。 */
  problems?: string[];
  /** 归属（W11）：学习者 = 所有项目都能读；项目 = 只给这几个项目读。程序按它算每个会话能读什么。 */
  owner: MaterialOwner;
  /** 学习者经界面或主对话明确选过归属；之后的自动分流不得覆盖。 */
  ownerChosen?: true;
  /** 分流判为“学过的”（学习者的笔记 / 别处的学习记录）：标渠道；外部导入的指针指向这份资料。 */
  learned?: { channel: '笔记' | '对话记录' };
  /** 从哪个项目导入的（只记，不等于归属）。 */
  importedFrom?: string;
  /** 处理过它的导入会话 id（W11 §4，工作层的改动在这些会话的正本里）。 */
  processedBy?: string[];
  /** 学习者删了（只标，不删文件：已有引用照旧能定位，标“资料已删”）。 */
  removed?: { at: string };
  /**
   * 上传时归哪边（资料 / 学过的）、归谁拿不准，先按扩展名放了，交导入会话判（W12 §1.6）；判完去掉。
   * upload / file = 那份上传（判完在主对话里记 upload_routed）。
   */
  classify?: { upload: string; file: string };
}

/** 资料的归属（记录/资料.md「存在一处、按归属读」）。 */
export type MaterialOwner = { kind: 'learner' } | { kind: 'project'; projects: string[] };

/** 改一份资料的归属：learner = 学习者级；project = 只给 projects 里的项目（不给 = 只给当前项目）。 */
export interface SetMaterialOwnerRequest {
  owner: 'learner' | 'project';
  projects?: string[];
}

export interface AddMaterialRequest {
  kind: MaterialKind;
  origin: string;
  title?: string;
  /** 仓库：固定到哪次提交；不给 = 当时的 HEAD。 */
  commit?: string;
  /** 不给 = 只归发起导入的项目。 */
  owner?: MaterialOwner;
  /** 判为学过的：渠道。 */
  learned?: { channel: '笔记' | '对话记录' };
  /** 先按扩展名放、交导入会话判（W12 §1.6）。 */
  classify?: { upload: string; file: string };
}

export interface ProjectMaterialView {
  /** 资料 id（引用写 `资料id/文件:行号`）。 */
  material: string;
  title: string;
  /** missing 时没有。 */
  kind?: MaterialKind;
  addedAt: string;
  /** 记录里有、资料目录里找不到了。 */
  missing?: boolean;
  origin?: string;
  version?: string;
  fetchedAt?: string;
  status?: MaterialStatus;
  problems?: string[];
  owner?: MaterialOwner;
  learned?: MaterialSource['learned'];
  classificationPending?: boolean;
}

export interface ProjectMaterialsResponse {
  mainSessionId: string;
  materials: ProjectMaterialView[];
  /** 恒为 true：各对话只在本项目能读的资料里查（按归属；别的项目的读不到）。 */
  restricted: boolean;
}

export interface ProjectMaterialsRequest {
  /** 要去掉的资料 id。 */
  remove?: string[];
}

// ───────────── 导入入口与项目页（工单 W9） ─────────────

/** 一次上传里的一份（单个文件，或整个笔记文件夹）分到了哪边、落到了哪。 */
export interface UploadItemView {
  upload: string;
  /** 上传里的相对路径（文件夹 = 文件夹名）。 */
  file: string;
  at: string;
  routedTo: '资料' | '学过的';
  by: 'model' | 'learner';
  reason?: string;
  /** 归属（W11）：分流时判的，或之后改的（取那份资料现在的归属）。 */
  owner?: '学习者' | '项目';
  /** 进了资料：资料 id。 */
  material?: string;
  /** 进了学过的：外部导入 id。 */
  import?: string;
  /** 没能落下的原因（这种文件还转不了等）。 */
  problem?: string;
}

export interface UploadsResponse {
  items: UploadItemView[];
}

/** 学习者改判：这份改去另一边。 */
export interface RerouteRequest {
  upload: string;
  file: string;
  to: '资料' | '学过的';
}

/** 项目说明：当前值 + 全部历史（只追加）。 */
export interface ProjectInstructionsResponse {
  text: string;
  history: { at: string; by: 'learner' | 'main'; text: string; line: number }[];
  /** 上限（字）。 */
  limit: number;
}

export interface ProjectInstructionsRequest {
  text: string;
  expectedLine?: number;
}

/** GET /settings/mineru-token 回 { set }；PUT 发 { token }（空串 = 删掉），回 { set }。临时入口。 */
export interface MineruTokenBody {
  set: boolean;
}
