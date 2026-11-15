// 项目外壳的只读能力：原件浏览、对话内容搜索与稳定的原文片段。
import type { MaterialOwner, MaterialStatus } from './protocol.ts';

export interface MaterialOriginalFile {
  /** 原件目录内的相对路径；文件夹的结构不打平。 */
  file: string;
  bytes: number;
  mediaType: string;
  /** HTML / SVG 按文字查看，其他不能安全预览的格式只下载。 */
  preview: 'pdf' | 'image' | 'text' | 'download';
}

export interface MaterialOriginalsResponse {
  projectId: string;
  material: string;
  title: string;
  origin: string;
  version: string;
  fetchedAt: string;
  owner: MaterialOwner;
  status: MaterialStatus;
  files: MaterialOriginalFile[];
  /** 文件数量超过本次目录上限；不能当成完整目录。 */
  truncated: boolean;
}

export interface WorkspaceMessage {
  /** 正本行号；编辑过的发话仍使用原发话的位置。 */
  line: number;
  at: string;
  role: 'user' | 'assistant';
  text: string;
  edited?: true;
}

export interface WorkspaceLocation {
  projectId: string;
  projectTitle: string;
  sessionId: string;
  sessionTitle: string;
}

export type WorkspaceSearchSource = 'page' | 'messages';

export interface WorkspacePageTarget {
  /** 当前页面里的文件，或学习者发话在页面上的名称。 */
  path: string;
  /** 打开后定位并突出显示的文字。 */
  text: string;
}

export interface WorkspaceMessageSearchHit extends WorkspaceLocation {
  kind: 'message';
  line: number;
  at: string;
  role: WorkspaceMessage['role'];
  snippet: string;
  /** 前后各一条发话的短片段；完整原文经 excerpt 接口读取。 */
  context: WorkspaceMessage[];
}

export interface WorkspacePageSearchHit extends WorkspaceLocation {
  kind: 'page';
  line: number;
  at: string;
  snippet: string;
  target: WorkspacePageTarget;
}

export type WorkspaceSearchHit = WorkspaceMessageSearchHit | WorkspacePageSearchHit;

export interface WorkspaceSearchResponse {
  query: string;
  source: WorkspaceSearchSource;
  hits: WorkspaceSearchHit[];
  total: number;
}

export interface WorkspaceExcerptResponse extends WorkspaceLocation {
  line: number;
  /** 命中发话及前后各两条；不执行页面文件，不重放历史页面。 */
  messages: WorkspaceMessage[];
}
