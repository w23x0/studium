// 驱动接口（agent 驱动对话、编排测试用；见 原型/驱动.md）：核心 ↔ 驱动工具之间的类型。
import type { SessionSummary } from './protocol.ts';

/** 一个会话此刻的样子：正本几行、在不在跑。 */
export interface DriveSessionState extends SessionSummary {
  lines: number;
  running: boolean;
}

/** GET /api/projects/<项目 id 或 _quick>/wait：等到对话停下（可连后台增量记忆提炼一起等）。 */
export interface DriveWaitResponse {
  idle: boolean;
  waitedMs: number;
  busy: string[];
  tidying: string[];
  sessions: DriveSessionState[];
}

/** GET /api/sessions/<id>/transcript?from=<行号>：带行号的对话原文（同模型读到的原文渲染）。 */
export interface DriveTranscriptResponse {
  sessionId: string;
  from: number;
  lines: number;
  text: string;
}

/** POST /api/sessions/<id>/tidy：立即将指定单栏学习串排入后台增量记忆提炼并等待完成。 */
export interface DriveTidyResponse {
  sessionId: string;
  ledger: string;
}
