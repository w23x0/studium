import type { SessionSummary } from './protocol.ts';
import type { LogRecord } from './records.ts';

/** 界面“最近活动”：发话、页面内容与学习者操作；后台上下文、维护与模型流水不顶走最近学过的串。 */
export function isVisibleActivity(record: LogRecord): boolean {
  switch (record.type) {
    case 'session_opened':
    case 'user_message':
    case 'assistant_message':
    case 'message_edited':
    case 'message_reaction':
    case 'message_tidied':
    case 'component_version':
      return true;
    case 'component_action':
      return record.state !== true;
    case 'page_change':
    case 'page_ops':
      return record.by === 'model';
    default:
      return false;
  }
}

/** 初次列表与 SSE 共用一份活动时间；旧服务没有可见活动字段时保留原来的排序。 */
export function sessionActivityAt(
  session: SessionSummary,
  activity: Readonly<Record<string, string>> = {},
): string {
  const saved = session.lastVisibleAt ?? session.lastAt ?? session.openedAt;
  const live = activity[session.sessionId];
  return live !== undefined && live > saved ? live : saved;
}
