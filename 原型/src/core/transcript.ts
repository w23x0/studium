// 对话原文 → 给模型读的带行号文本（00 原则 8）。行号 = 正本 JSONL 的行号，引用只写行号。
// 只放对话本身（学习者、教学、程序推的事）、当轮冻结的沙盒图片快照指针，以及旧学习交互记录；
// 沙盒动作、工具调用内部过程、原始消息不放。
import { quotesPrefix } from '../shared/quotes.ts';
import type { LogRecord, NumberedRecord } from '../shared/records.ts';
import { localMinute } from '../shared/time.ts';
import { messageImageFile } from '../shared/protocol-images.ts';

/**
 * labelOf：别的会话发来的话写谁发的（不给就写会话 id）；self：这个会话自己的模型写作什么（学习对话 = 教学）。
 * 热分叉继承自母串的前缀记录若带有 `originSessionId` 且不同于当前会话，保留 `母串id:L行号` 原坐标，绝不重编。
 */
export function renderTranscript(
  records: NumberedRecord[],
  labelOf: (sessionId: string) => string = (id) => id,
  self = '教学',
): string {
  const out: string[] = [];
  const opened = records.find(
    ({ record, originSessionId }) =>
      record.type === 'session_opened' && originSessionId === undefined,
  )?.record;
  const selfSessionId = opened?.type === 'session_opened' ? opened.sessionId : undefined;
  for (const { line, record: r, originSessionId } of records) {
    const rowSessionId = originSessionId ?? selfSessionId;
    const one = speech(r, labelOf, self, rowSessionId);
    if (one === undefined) continue;
    const body = one.text.replace(/\n/g, '\n      ');
    const addr =
      originSessionId !== undefined && originSessionId !== selfSessionId
        ? `${originSessionId}:L${String(line)}`
        : `L${String(line)}`;
    out.push(`${addr} ${one.who}（${localMinute(r.at)}）：${body}`);
  }
  return out.join('\n');
}

function speech(
  r: LogRecord,
  labelOf: (sessionId: string) => string,
  self: string,
  sessionId?: string,
): { who: string; text: string } | undefined {
  switch (r.type) {
    case 'user_message':
      return {
        who: '学习者',
        text:
          `${quotesPrefix(r.quotes ?? [])}${r.text}` +
          (r.images ?? [])
            .map(
              (image) =>
                `\n（附图：${image.name}；${sessionId !== undefined ? `原件 只读/发话图片/${sessionId}/${messageImageFile(image)}` : `附件 ${image.id}`}）`,
            )
            .join(''),
      };
    case 'assistant_message':
      return {
        who: self,
        text:
          r.text +
          (r.snapshots ?? [])
            .map(
              (s) =>
                `\n（冻结图快照：${s.path} → 只读/冻结图/${s.sha256}${s.ext}${s.alt !== undefined ? `；图注：${s.alt}` : ''}）`,
            )
            .join(''),
      };
    case 'program_fact':
      return { who: '程序', text: r.text };
    case 'thread_message':
      return {
        who: `${labelOf(r.from)}${r.reply === true ? '回话' : '发来'}`,
        text: [
          r.text,
          ...(r.cited ?? []).map(
            (c) => `（附学习者原话 ${labelOf(c.session)} L${String(c.line)}）${c.text}`,
          ),
        ].join('\n'),
      };
    case 'message_edited':
      return r.by === 'learner'
        ? { who: '学习者', text: `（把第 ${String(r.line)} 行改成）${r.text}` }
        : { who: self, text: `（把第 ${String(r.line)} 行改成）${r.text}` };
    case 'component_action':
      return { who: '学习者', text: `（在组件上）${r.text}` };
    default:
      return undefined;
  }
}
