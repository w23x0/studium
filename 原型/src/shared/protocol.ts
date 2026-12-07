// 核心与界面之间的 HTTP / SSE 协议。界面只认这里的类型，不碰核心实现。
import type {
  ConversationKind,
  EngineeringLogOrigin,
  LineagePointer,
  MessageQuote,
  NumberedRecord,
} from './records.ts';

export type * from './protocol-learned.ts';

export interface SessionSummary {
  sessionId: string;
  kind: ConversationKind;
  title: string;
  openedAt: string;
  lastAt?: string;
  lastVisibleAt?: string;
  parent?: string;
  /** 随手快问串归入项目后的项目 id（或直接等于所属项目 id）。 */
  projectId?: string;
  /** `linear` = 现行单栏通用学习串；旧值只读展示。 */
  page?: 'stream' | 'env' | 'blocks' | 'linear';
  spawnedFrom?: LineagePointer;
  forkedFrom?: LineagePointer;
  engLogOrigin?: EngineeringLogOrigin;
  /** 最新一条本串稀疏路线路标草稿（项目主页列表展示用）。 */
  latestRouteNote?: string;
  /** 旧讨论串的历史结束标记。 */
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

export interface LineageView {
  kind: 'spawn' | 'fork';
  parentSessionId: string;
  parentTitle: string;
  line: number;
  excerpt?: string;
}

export interface RecordsResponse {
  records: NumberedRecord[];
  /** 热分叉继承自母串的前缀记录（保留母串 `originSessionId` 与原行号）。 */
  inherited?: NumberedRecord[];
  lineage?: LineageView;
  running: boolean;
}

/** 创建一条新的通用学习讨论串（平级直开 / 随手快问 / 拆新串 `spawn` / 热分叉 `fork` / 工程日志开串）。 */
export interface CreateThreadRequest {
  /** 所属项目 id；省略则创建不归项目的随手快问串。 */
  projectId?: string;
  title?: string;
  /** 首条学习者发言（可选；热分叉也可先建空分支再发话，或同时带首条发言）。 */
  text?: string;
  quotes?: MessageQuote[];
  images?: string[];
  spawnedFrom?: LineagePointer;
  forkedFrom?: LineagePointer;
  engLogOrigin?: EngineeringLogOrigin;
}

export interface CreateThreadResponse {
  session: SessionSummary;
}

export interface AssignThreadRequest {
  projectId: string;
}

export const CONVERSATION_KIND_LABELS: Record<ConversationKind, string> = {
  main: '历史项目对话',
  loop: '学习讨论串',
  import: '导入处理',
};

// ───────────── 原文与出处：资料浏览、全文检索、资料出处 ─────────────

export interface NumberedLine {
  n: number;
  text: string;
}

export interface MaterialSummary {
  id: string;
  title: string;
  sections: number;
  kind: MaterialKind;
  source: string;
  selected?: boolean;
}

export interface MaterialListResponse {
  materials: MaterialSummary[];
}

export interface TocEntry {
  num: string;
  title: string;
  file?: string;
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
  totalLines: number;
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
  line: number;
  snippet: string;
}

export interface SourceSearchResponse {
  query: string;
  hits: SearchHit[];
  total: number;
}

export interface CitationView {
  raw: string;
  start: number;
  end: number;
  material: string;
  file: string;
  from: number;
  to: number;
  resolved: boolean;
  problem?: string;
  materialTitle?: string;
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
  | { type: 'thinking'; sessionId: string; text: string }
  | { type: 'tool_input'; sessionId: string; id: string; name?: string; delta: string }
  | { type: 'running'; sessionId: string; running: boolean }
  | { type: 'activity'; sessionId: string; text: string }
  | { type: 'global_instructions'; rev: number };

export const API_PREFIX = '/api';

// ───────────── 项目资料与外部工程挂载 ─────────────

export const MATERIAL_KINDS = ['pdf', 'web', 'subtitle', 'repo', 'search', 'md', 'file'] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export type MaterialStatus = '处理中' | '可用' | '部分可用' | '失败';

export interface MaterialSource {
  id: string;
  title: string;
  kind: MaterialKind;
  origin: string;
  version: string;
  fetchedAt: string;
  converter?: string;
  status: MaterialStatus;
  problems?: string[];
  owner: MaterialOwner;
  ownerChosen?: true;
  learned?: { channel: '笔记' | '对话记录' };
  importedFrom?: string;
  processedBy?: string[];
  removed?: { at: string };
  classify?: { upload: string; file: string };
}

export type MaterialOwner = { kind: 'learner' } | { kind: 'project'; projects: string[] };

export interface SetMaterialOwnerRequest {
  owner: 'learner' | 'project';
  projects?: string[];
}

export interface AddMaterialRequest {
  kind: MaterialKind;
  origin: string;
  title?: string;
  commit?: string;
  owner?: MaterialOwner;
  learned?: { channel: '笔记' | '对话记录' };
  classify?: { upload: string; file: string };
}

export interface ProjectMaterialView {
  material: string;
  title: string;
  kind?: MaterialKind;
  addedAt: string;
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
  restricted: boolean;
}

export interface ProjectMaterialsRequest {
  remove?: string[];
}

export interface UploadItemView {
  upload: string;
  file: string;
  at: string;
  routedTo: '资料' | '学过的';
  by: 'model' | 'learner';
  reason?: string;
  owner?: '学习者' | '项目';
  material?: string;
  import?: string;
  problem?: string;
}

export interface UploadsResponse {
  items: UploadItemView[];
}

export interface RerouteRequest {
  upload: string;
  file: string;
  to: '资料' | '学过的';
}

/** 全局或项目说明视图：当前值 + 修订历史（只追加）。 */
export interface ProjectInstructionsResponse {
  text: string;
  rev: number;
  history: {
    at: string;
    by: 'learner' | 'main' | 'loop';
    text: string;
    line: number;
    fromSession?: string;
  }[];
  limit: number;
}

export interface ProjectInstructionsRequest {
  text: string;
  expectedLine?: number;
}

export interface EngineeringLogEntryView {
  dirId: string;
  dirName: string;
  line: number;
  ts: string;
  domain: string;
  kind: 'decision' | 'order' | 'observation';
  summary: string;
  origin?: string;
  basis?: string;
  raw: Record<string, unknown>;
}

export interface EngineeringDirView {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  exists: boolean;
  logLines: number;
  recentEntries: EngineeringLogEntryView[];
}

export interface AddEngineeringDirRequest {
  path: string;
  name?: string;
}

/** 纯确定性项目主页（Project Home）聚合数据。 */
export interface ProjectHomeResponse {
  projectId: string;
  title: string;
  instructions: ProjectInstructionsResponse;
  globalInstructions: ProjectInstructionsResponse;
  materialCount: number;
  engineeringDirs: EngineeringDirView[];
  /** 是否存在 2026-12-07 之前的旧版主对话聊天消息可供只读回看。 */
  hasLegacyMainChat: boolean;
}

export interface MineruTokenBody {
  set: boolean;
}
