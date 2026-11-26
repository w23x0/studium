// 驱动接口（agent 驱动对话、编排测试用；见 原型/驱动.md）：核心 ↔ 驱动工具之间的类型。
// 浏览器界面不用这些；命令行工具 scripts/drive/ 与以后可能的 MCP 包装都按这里取。
import type { SessionSummary } from './protocol.ts';

/** 一个会话此刻的样子：正本几行、在不在跑。 */
export interface DriveSessionState extends SessionSummary {
  lines: number;
  running: boolean;
}

/** GET /api/projects/<主对话 id>/wait：等到项目里所有对话都停下、没有在传的话（可连记忆整理一起等）。 */
export interface DriveWaitResponse {
  /** 真 = 在时限内安静下来了；假 = 到时限还有在跑的。 */
  idle: boolean;
  waitedMs: number;
  /** 还在跑或排着队的会话。 */
  busy: string[];
  /** 正在 / 排着做记忆整理的学习对话（记忆整理全局一次一个，不分项目）。 */
  tidying: string[];
  sessions: DriveSessionState[];
}

/** GET /api/sessions/<id>/transcript?from=<行号>：带行号的对话原文（同模型读到的原文渲染）。 */
export interface DriveTranscriptResponse {
  sessionId: string;
  /** 从这一行起（含）。 */
  from: number;
  /** 正本现在几行。 */
  lines: number;
  text: string;
}

export interface DrivePageFile {
  path: string;
  /** 最后改它的那一行。 */
  line: number;
  bytes: number;
  /** 文字文件的内容（超长截断）；图片等不给。 */
  text?: string;
  truncated?: true;
}

/** 块页面上的一块（驱动工具看页面用）：按从上到下排，depth = 在第几层组里。 */
export interface DrivePageBlock {
  id: string;
  kind: string;
  version: number;
  depth: number;
  title?: string;
  collapsed?: true;
  /** 文字内容（学习者的话：页面上显示的样子；图片等不给）。 */
  text?: string;
  /** 学习者的原话（整理过时与 text 不同）。 */
  original?: string;
  bytes?: number;
  truncated?: true;
}

/** GET /api/sessions/<学习 id>/page-content?line=<行号>：某一刻（默认现在）页面上的块与辅助文件。 */
export interface DrivePageResponse {
  sessionId: string;
  /** 算到这一行之前（不含）；现在 = 正本行数 + 1。 */
  atLine: number;
  blocks: DrivePageBlock[];
  /** 拿掉的块的名字。 */
  removed: string[];
  files: DrivePageFile[];
}
