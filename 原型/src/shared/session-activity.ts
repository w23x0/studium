import type { SessionSummary } from './protocol.ts';
import type { LogRecord } from './records.ts';

/** 界面“最近活动”：发话、回复、改话与路标；后台维护与模型原始流水不顶走最近学过的串。 */
export function isVisibleActivity(record: LogRecord): boolean {
  switch (record.type) {
    case 'session_opened':
    case 'user_message':
    case 'assistant_message':
    case 'message_edited':
    case 'message_reaction':
    case 'route_note':
      return true;
    case 'component_action':
      return record.state !== true;
    case 'page_ops':
      return record.by === 'model';
    default:
      return false;
  }
}

export function sessionActivityAt(
  session: SessionSummary,
  activity: Readonly<Record<string, string>> = {},
): string {
  const saved = session.lastVisibleAt ?? session.lastAt ?? session.openedAt;
  const live = activity[session.sessionId];
  return live !== undefined && live > saved ? live : saved;
}
