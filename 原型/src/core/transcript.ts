// 对话原文 → 给模型读的带行号文本（00 原则 8）。行号 = 正本 JSONL 的行号，引用只写行号。
// 只放对话本身（学习者、教学、程序推的事）、学习者在组件上的操作，以及页面工具改了什么（教学的内容多半写在页面上，原文要
// 接住当时给过的内容：块页面写成动作、块名与内容，学习对话 §11.6）；沙盒动作、别的工具调用、原始消息不放。内容指纹不进。
import { BLOCK_TOOLS, pageExt } from '../shared/page-blocks.ts';

/** W23 / W25 旧页面工具的名字（旧记录里有）。 */
const OLD_PAGE_TOOLS = { write: 'page_write', edit: 'page_edit', remove: 'page_delete' } as const;
import type { LogRecord, NumberedRecord } from '../shared/records.ts';
import { quotesPrefix } from '../shared/stream-page.ts';
import { localMinute } from '../shared/time.ts';
import { messageImageFile } from '../shared/protocol-images.ts';

/**
 * labelOf：别的会话发来的话写谁发的（不给就写会话 id）；self：这个会话自己的模型写作什么（学习对话 = 教学）。
 * 学习对话对学习者话的整理（W17）同一行只放最后一次。
 */
export function renderTranscript(
  records: NumberedRecord[],
  labelOf: (sessionId: string) => string = (id) => id,
  self = '教学',
): string {
  const lastTidy = new Map<number, number>();
  for (const { line, record: r } of records) {
    if (r.type === 'message_tidied') lastTidy.set(r.line, line);
  }
  const out: string[] = [];
  const opened = records.find(({ record }) => record.type === 'session_opened')?.record;
  const sessionId = opened?.type === 'session_opened' ? opened.sessionId : undefined;
  for (const { line, record: r } of records) {
    if (r.type === 'message_tidied' && lastTidy.get(r.line) !== line) continue;
    const one = speech(r, labelOf, self, sessionId);
    if (one === undefined) continue;
    const body = one.text.replace(/\n/g, '\n      ');
    out.push(`L${String(line)} ${one.who}（${localMinute(r.at)}）：${body}`);
  }
  return out.join('\n');
}

/** W14 前开场时程序附的内容接在交代后面的写法。 */
const OLD_ATTACHED = '\n\n（程序附）';

/** 一条记录在对话原文里谁说了什么；学习者在组件上的操作也算（会话/学习对话.md §3）。 */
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
          (r.replyTo !== undefined
            ? `（回在「${r.replyTo.pointer}」下面）${r.text}`
            : `${quotesPrefix(r.quotes ?? [])}${r.text}`) +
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
          // W14 前程序附的内容拼在 text 末尾（“（程序附）……”）；W14 起另存 attached。旧行渲染时去掉，正本不动
          r.attached === undefined ? r.text.split(OLD_ATTACHED)[0] : r.text,
          ...(r.cited ?? []).map(
            (c) => `（附学习者原话 ${labelOf(c.session)} L${String(c.line)}）${c.text}`,
          ),
        ].join('\n'),
      };
    case 'message_edited':
      return r.by === 'learner'
        ? { who: '学习者', text: `（把第 ${String(r.line)} 行改成）${r.text}` }
        : { who: self, text: `（把第 ${String(r.line)} 行改成）${r.text}` };
    case 'message_tidied':
      return {
        who: '整理',
        text: `（L${String(r.line)} 学习者的话，学习对话整理的，不是原话）\n${r.text}`,
      };
    case 'component_action':
      return { who: '学习者', text: `（在组件上）${r.text}` };
    case 'tool_call': {
      const text = r.isError ? undefined : pageEdit(r.name, r.args);
      return text === undefined ? undefined : { who: `${self}·页面`, text };
    }
    // 旧数据：区域图学习页的子代理交回的话
    case 'subagent_result':
      return { who: '子代理交回', text: r.text };
    default:
      return undefined;
  }
}

/** 代码类文件在原文里最多放多少字（Markdown 全放：那就是给学习者读的话）。 */
const CODE_CHARS = 1500;

/** 页面工具成功的一次调用写成原文（W23）：写了什么、把哪段改成哪段、删了什么；不是页面工具返回 undefined。 */
function pageEdit(name: string, raw: unknown): string | undefined {
  const a = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const body = (path: string, t: string) =>
    pageExt(path) === '.md' || t.length <= CODE_CHARS
      ? t
      : `${t.slice(0, CODE_CHARS)}\n……（共 ${String(t.length)} 字，后面略）`;
  const cmp = a.compare === true ? '，给学习者看前后对比' : '';
  switch (name) {
    case BLOCK_TOOLS.page:
      return blockOps(a, body, cmp);
    case OLD_PAGE_TOOLS.write: {
      const path = str(a.path);
      if (typeof a.from === 'string' && a.from.trim() !== '') {
        return `（把 ${a.from.trim()} 拷到页面的 ${path}${cmp}）`;
      }
      // 只挪位置（W25）：不改内容，挪到某一项后面、这一轮当前写到的地方，或拿出页面上的表
      if (typeof a.content !== 'string') {
        const after = str(a.after).trim();
        return after !== ''
          ? `（把页面的 ${path} 挪到 ${after} 后面）`
          : a.place === false
            ? `（把页面的 ${path} 拿出页面上的表）`
            : `（把页面的 ${path} 挪到这一轮当前写到的地方）`;
      }
      return `（写了页面的 ${path}${cmp}）\n${body(path, str(a.content))}`;
    }
    case OLD_PAGE_TOOLS.edit: {
      const edits = Array.isArray(a.edits) ? (a.edits as Record<string, unknown>[]) : [];
      return edits
        .map((e, i) => {
          const path = str(e.path);
          const head = `（改了页面的 ${path}${i === 0 ? cmp : ''}${e.replace_all === true ? '，所有出现处' : ''}）`;
          const neu = str(e.new_string);
          return `${head}把\n「${body(path, str(e.old_string))}」\n${neu === '' ? '删掉' : `改成\n「${body(path, neu)}」`}`;
        })
        .join('\n');
    }
    case OLD_PAGE_TOOLS.remove:
      return `（删了页面的 ${str(a.path)}）`;
    default:
      return undefined;
  }
}

/** 块页面的一次 page 调用写成原文：每条“动作 块名（位置）”，内容接在下面。 */
function blockOps(
  a: Record<string, unknown>,
  body: (path: string, t: string) => string,
  cmp: string,
): string {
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
