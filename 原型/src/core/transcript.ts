// 对话原文 → 给模型读的带行号文本（00 原则 8）。行号 = 正本 JSONL 的行号，引用只写行号。
// 只放对话本身（学习者、教学、程序推的事）、学习者在交互块上的操作，以及块页面工具改了什么（块页面 §6）；
// 沙盒动作、别的工具调用、原始消息不放。内容指纹不进。
import { BLOCK_TOOLS, pageExt, quotesPrefix } from '../shared/page-blocks.ts';
import type { LogRecord, NumberedRecord } from '../shared/records.ts';
import { localMinute } from '../shared/time.ts';
import { messageImageFile } from '../shared/protocol-images.ts';

/**
 * labelOf：别的会话发来的话写谁发的（不给就写会话 id）；self：这个会话自己的模型写作什么（学习对话 = 教学）。
 */
export function renderTranscript(
  records: NumberedRecord[],
  labelOf: (sessionId: string) => string = (id) => id,
  self = '教学',
): string {
  const out: string[] = [];
  const opened = records.find(({ record }) => record.type === 'session_opened')?.record;
  const sessionId = opened?.type === 'session_opened' ? opened.sessionId : undefined;
  for (const { line, record: r } of records) {
    const one = speech(r, labelOf, self, sessionId);
    if (one === undefined) continue;
    const body = one.text.replace(/\n/g, '\n      ');
    out.push(`L${String(line)} ${one.who}（${localMinute(r.at)}）：${body}`);
  }
  return out.join('\n');
}

/** 一条记录在对话原文里谁说了什么；学习者在交互块上的操作也算（会话/学习对话.md §3）。 */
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
      return { who: self, text: r.text };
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
    case 'tool_call': {
      const text = r.isError || r.name !== BLOCK_TOOLS.page ? undefined : blockOps(r.args);
      return text === undefined || text === '' ? undefined : { who: `${self}·页面`, text };
    }
    default:
      return undefined;
  }
}

/** 代码类文件在原文里最多放多少字（Markdown 全放：那就是给学习者读的话）。 */
const CODE_CHARS = 1500;

/** 块页面的一次 page 调用写成原文：每条“动作 块名（位置）”，内容接在下面。 */
function blockOps(raw: unknown): string {
  const a = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const body = (path: string, t: string) =>
    pageExt(path) === '.md' || t.length <= CODE_CHARS
      ? t
      : `${t.slice(0, CODE_CHARS)}\n……（共 ${String(t.length)} 字，后面略）`;
  const cmp = a.compare === true ? '，给学习者看前后对比' : '';
  const ops = Array.isArray(a.ops) ? (a.ops as Record<string, unknown>[]) : [];
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const pos = (o: Record<string, unknown>) =>
    str(o.after) !== ''
      ? `，在 ${str(o.after)} 之后`
      : str(o.before) !== ''
        ? `，在 ${str(o.before)} 之前`
        : str(o.into) !== ''
          ? `，放进 ${str(o.into)}`
          : '';
  const content = (o: Record<string, unknown>) => {
    if (str(o.from) !== '') return `（内容拷自 ${str(o.from)}）`;
    const t = typeof o.content === 'string' ? o.content : '';
    return t === '' ? '' : `\n${body(o.kind === 'html' ? 'x.html' : 'x.md', t)}`;
  };
  return ops
    .map((o, i) => {
      const id = str(o.id);
      const tail = i === 0 ? cmp : '';
      switch (o.op) {
        case 'insert':
          return o.kind === 'group'
            ? `（新增组 ${id}${str(o.title) !== '' ? `「${str(o.title)}」` : ''}${pos(o)}${Array.isArray(o.ids) ? `，收进 ${(o.ids as unknown[]).map(String).join('、')}` : ''}）`
            : `（新增 ${id || '一块'}${pos(o)}${tail}）${content(o)}`;
        case 'replace':
          return `（整块改写 ${id}，原第 ${String(o.version)} 版${tail}）${content(o)}`;
        case 'edit': {
          const edits = Array.isArray(o.edits) ? (o.edits as Record<string, unknown>[]) : [];
          return edits
            .map((e) => {
              const neu = typeof e.new === 'string' ? e.new : '';
              const old = typeof e.old === 'string' ? e.old : '';
              return `（改了 ${id}${tail}）把\n「${body('x.md', old)}」\n${neu === '' ? '删掉' : `改成\n「${body('x.md', neu)}」`}`;
            })
            .join('\n');
        }
        case 'move':
          return `（挪了 ${id}${pos(o)}）`;
        case 'remove':
          return `（拿掉 ${id}）`;
        case 'split':
          return `（拆开 ${id}：从「${str(o.at_text)}」起成了 ${str(o.new_id) || '新的一块'}）`;
        case 'merge':
          return `（把 ${Array.isArray(o.ids) ? (o.ids as unknown[]).map(String).join('、') : ''} 并进 ${id}）`;
        case 'set':
          return `（设置组 ${id}：${[str(o.title) !== '' ? `标题「${str(o.title)}」` : '', o.collapsed === true ? '收起' : o.collapsed === false ? '展开' : '', o.layout === 'row' ? '并排' : o.layout === 'column' ? '上下排' : ''].filter(Boolean).join('，')}）`;
        case 'asset':
          return o.delete === true
            ? `（删了辅助文件 ${str(o.path)}）`
            : `（写了辅助文件 ${str(o.path)}）${content({ ...o, kind: pageExt(str(o.path)) === '.md' ? 'md' : 'html' })}`;
        default:
          return '';
      }
    })
    .filter((x) => x !== '')
    .join('\n');
}
