// 项目外壳与全局讨论串的只读能力：原件浏览、对话全文搜索与稳定的原文片段。
import type { MaterialOwner, MaterialStatus } from './protocol.ts';

export interface MaterialOriginalFile {
  file: string;
  bytes: number;
  mediaType: string;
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
  truncated: boolean;
}

export interface WorkspaceMessage {
  line: number;
  at: string;
  role: 'user' | 'assistant';
  text: string;
  edited?: true;
}

export interface WorkspaceLocation {
  /** 所属项目 id；未归属项目的随手快问串为空串 `""`。 */
  projectId: string;
  projectTitle: string;
  sessionId: string;
  sessionTitle: string;
}

export type WorkspaceSearchSource = 'messages';

export interface WorkspaceMessageSearchHit extends WorkspaceLocation {
  kind: 'message';
  line: number;
  at: string;
  role: WorkspaceMessage['role'];
  snippet: string;
  context: WorkspaceMessage[];
}

export type WorkspaceSearchHit = WorkspaceMessageSearchHit;

export interface WorkspaceSearchResponse {
  query: string;
  source: WorkspaceSearchSource;
  hits: WorkspaceSearchHit[];
  total: number;
}

export interface WorkspaceExcerptResponse extends WorkspaceLocation {
  line: number;
  messages: WorkspaceMessage[];
}
