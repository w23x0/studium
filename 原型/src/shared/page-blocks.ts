// 块页面（11-26，`原型/块页面.md` §2–§6）。原始上下文是只追加的正本；学习者看到的页面是把正本里的
// 页面操作（page_ops）依次施加得到的一棵块树。两边靠块的名字（不变）与版本（内容每改一次加一）连起来；版本不记进正本，
// 重放时程序自己数。本文件是核心、界面、浏览器里的底座共用的纯函数：重放、改动标记、正在写的块、小窗消息、路径与引用。
//
// 块：md（Markdown 与公式）· html（可运行的片段）· image（图）· group（装别的块，可带标题、收起、并排）· learner（学习者的
// 一句话：原话在正本里，页面上可以有整理过的样子）。学习者的话由程序按行号起名 L<行号>（开场照抄带来的 L<行号>.<序号>）。
import type { MessageImage } from './protocol-images.ts';
import type {
  LogRecord,
  MessageQuote,
  NumberedRecord,
  PageOp,
  PagePos,
  SessionOpened,
} from './records.ts';

/** 单个页面文件最大多少字节（大段数据用脚本生成；图片也够用）。 */
export const MAX_PAGE_FILE_BYTES = 512 * 1024;

/** 能放上页面的文件种类：扩展名 → 送给浏览器时的类型；binary = 只能经 from 拷来。 */
export const PAGE_TYPES: Record<string, { mime: string; binary?: true }> = {
  '.html': { mime: 'text/html; charset=utf-8' },
  '.md': { mime: 'text/markdown; charset=utf-8' },
  '.css': { mime: 'text/css; charset=utf-8' },
  '.js': { mime: 'text/javascript; charset=utf-8' },
  '.mjs': { mime: 'text/javascript; charset=utf-8' },
  '.json': { mime: 'application/json; charset=utf-8' },
  '.svg': { mime: 'image/svg+xml; charset=utf-8' },
  '.txt': { mime: 'text/plain; charset=utf-8' },
  '.csv': { mime: 'text/csv; charset=utf-8' },
  '.png': { mime: 'image/png', binary: true },
  '.jpg': { mime: 'image/jpeg', binary: true },
  '.jpeg': { mime: 'image/jpeg', binary: true },
  '.gif': { mime: 'image/gif', binary: true },
  '.webp': { mime: 'image/webp', binary: true },
};

export function pageExt(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

/** 检查并规整一个页面路径（相对、用 /、没有 .. 与点开头的段、扩展名认得）；不行返回 { error }。 */
export function checkPagePath(raw: string): string | { error: string } {
  const p = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (p === '') return { error: 'path 不能是空的' };
  if (p.startsWith('/')) return { error: `页面路径要写相对的（如 内容/受力.js）：${p}` };
  const segs = p.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) {
    return { error: `页面路径里不能有空段、. 、.. 或点开头的段：${p}` };
  }
  if (p.length > 200) return { error: '路径太长' };
  if (PAGE_TYPES[pageExt(p)] === undefined) {
    return {
      error: `不认识的文件种类：${p}。能用的：${Object.keys(PAGE_TYPES).join(' ')}`,
    };
  }
  return p;
}

/** 底座给页面的颜色变量（跟界面的浅色 / 深色；提示词 loop-page.md、底座的阅读样式用这几个名字）。 */
export const PAGE_COLORS = {
  light: {
    bg: '#fdfdfd',
    fg: '#18181b',
    muted: '#71717a',
    border: '#e4e4e7',
    accent: 'oklch(0.488 0.217 264)',
  },
  dark: {
    bg: '#000000',
    fg: '#f5f5f5',
    muted: '#a3a3a3',
    border: 'rgb(255 255 255 / 10%)',
    accent: 'oklch(0.571 0.21 264)',
  },
};

/** 学习者选中的几处交给模型时怎么写（很长只带开头和结尾；带前后几个字的写明在哪两段字中间）。 */
export function quotesPrefix(qs: readonly MessageQuote[]): string {
  if (qs.length === 0) return '';
  const one = (q: MessageQuote): string => {
    if (q.component !== undefined) return `组件「${q.component}」`;
    const t = q.text ?? '';
    const shown = t.length > 300 ? `${t.slice(0, 160)}……${t.slice(-100)}` : t;
    const where =
      q.before !== undefined || q.after !== undefined
        ? `（前面是“${q.before ?? ''}”，后面是“${q.after ?? ''}”）`
        : '';
    const at =
      q.block !== undefined
        ? `块 ${q.block}${q.version !== undefined ? `（他看到的是第 ${String(q.version)} 版）` : ''}里的这段`
        : q.file !== undefined
          ? `页面 ${q.file} 里的这段`
          : q.line !== undefined
            ? `第 ${String(q.line)} 行里的这段`
            : '这段';
    return `${at}：\n「${shown}」${where}`;
  };
  if (qs.length === 1 && qs[0] !== undefined) return `学习者选中了${one(qs[0])}\n\n`;
  return `学习者选中了 ${String(qs.length)} 处：\n${qs.map((q, i) => `${String(i + 1)}. ${one(q)}`).join('\n')}\n\n`;
}

/** 页面工具的名字（英文，接口只认英文）。 */
export const BLOCK_TOOLS = { page: 'page', read: 'page_read' } as const;

/** 页面本身（树根）在工具参数里的写法。 */
export const PAGE_ROOT_NAME = 'page';

export type BlockKind = 'md' | 'html' | 'image' | 'group' | 'learner';

/** 这次学习的页面按块走。 */
export function isPageLoop(page: SessionOpened['page']): boolean {
  return page === 'blocks';
}

/** 一块的一版内容：按指纹存的，或直接是文字（学习者整理过的话等）。 */
export interface BlockContent {
  hash?: string;
  text?: string;
  ext?: string;
}

export interface Block {
  id: string;
  kind: BlockKind;
  /** 现在的内容（学习者的话：整理过的样子；没整理过就没有，显示原话）。 */
  content: BlockContent;
  version: number;
  /** 各版内容（第 i 项是第 i+1 版）与它生效的那一行。 */
  versions: (BlockContent & { line: number })[];
  parent: string;
  /** 只对 group：孩子的先后。 */
  children: string[];
  title?: string;
  collapsed?: boolean;
  layout?: 'row';
  /** 不在页面上（拿掉了；挪回来就回来）。 */
  removed?: boolean;
  /** 拆开时来自哪一块。 */
  from?: string;
  /** 合并时并到了哪一块。 */
  into?: string;
  /** 接着哪一块说的（学习者选中那块说的话、那一轮接着写的回应）：新的话排在已有的接着它说的后面。 */
  anchor?: string;
  /** 新建在哪一行、最后一次变化在哪一行。 */
  created: number;
  line: number;
  learner?: LearnerInfo;
}

export interface LearnerInfo {
  /** 他说这句话的那一行。 */
  line: number;
  at: string;
  original: string;
  /** 他是选中哪几处说的（给人看的一行一处）。 */
  quotes?: string[];
  images?: MessageImage[];
  /** 在哪个交互块上的操作。 */
  op?: string;
}

/** 这一轮接下来没写位置的块接在哪；anchor = 这一轮是接着哪句学习者的话。 */
export interface PageCursor {
  parent: string;
  after: string | null;
  anchor?: string;
}

export interface PageState {
  blocks: Map<string, Block>;
  /** 页面本身的孩子。 */
  root: string[];
  assets: Map<string, { hash: string; line: number }>;
  cursor: PageCursor;
}

export function emptyPage(): PageState {
  return { blocks: new Map(), root: [], assets: new Map(), cursor: { parent: '', after: null } };
}

/** 一个父亲的孩子列表（'' = 页面本身）。 */
export function childrenOf(s: PageState, parent: string): string[] {
  if (parent === '') return s.root;
  return s.blocks.get(parent)?.children ?? [];
}

/** 一块现在在不在页面上（自己和所有上层都没被拿掉）。 */
export function onPage(s: PageState, id: string): boolean {
  const seen = new Set<string>();
  let b = s.blocks.get(id);
  while (b !== undefined) {
    if (b.removed === true || seen.has(b.id)) return false;
    seen.add(b.id);
    if (b.parent === '') return s.root.includes(b.id);
    const p = s.blocks.get(b.parent);
    if (p === undefined || !p.children.includes(b.id)) return false;
    b = p;
  }
  return false;
}

/** a 是不是 b 自己或 b 里面的（挪动时不能挪进自己）。 */
export function within(s: PageState, a: string, b: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = a;
  while (cur !== undefined && cur !== '' && !seen.has(cur)) {
    if (cur === b) return true;
    seen.add(cur);
    cur = s.blocks.get(cur)?.parent;
  }
  return false;
}

function detach(s: PageState, id: string): void {
  const b = s.blocks.get(id);
  if (b === undefined) return;
  const list = childrenOf(s, b.parent);
  const i = list.indexOf(id);
  if (i < 0) return;
  list.splice(i, 1);
  // 这一轮接在它后面的：改接在它前面那一块后面
  if (s.cursor.parent === b.parent && s.cursor.after === id) s.cursor.after = list[i - 1] ?? null;
}

function removeBlock(s: PageState, id: string): void {
  const b = s.blocks.get(id);
  if (b === undefined) return;
  if (within(s, s.cursor.parent, id)) {
    const list = childrenOf(s, b.parent);
    const i = list.indexOf(id);
    s.cursor = { ...s.cursor, parent: b.parent, after: i > 0 ? (list[i - 1] ?? null) : null };
  }
  detach(s, id);
  b.removed = true;
}

function attach(s: PageState, id: string, pos: PagePos): void {
  const b = s.blocks.get(id);
  if (b === undefined) return;
  b.parent = s.blocks.has(pos.parent) ? pos.parent : '';
  const list = childrenOf(s, b.parent);
  if (pos.after === null) {
    list.unshift(id);
    return;
  }
  const j = list.indexOf(pos.after);
  if (j < 0) list.push(id);
  else list.splice(j + 1, 0, id);
}

/** 施加一条页面操作（重放和页面工具的预演都经这里）。 */
export function applyOp(s: PageState, op: PageOp, line: number): void {
  switch (op.op) {
    case 'insert': {
      const src = op.from !== undefined ? s.blocks.get(op.from) : undefined;
      const content: BlockContent = {
        ...(op.hash !== undefined ? { hash: op.hash } : {}),
        ...(op.ext !== undefined ? { ext: op.ext } : {}),
      };
      const b: Block = {
        id: op.id,
        kind: op.kind,
        content,
        version: 1,
        versions: [{ ...content, line }],
        parent: op.parent,
        children: [],
        ...(op.title !== undefined ? { title: op.title } : {}),
        ...(op.collapsed === true ? { collapsed: true } : {}),
        ...(op.layout !== undefined ? { layout: op.layout } : {}),
        ...(op.from !== undefined ? { from: op.from } : {}),
        created: line,
        line,
        ...(op.kind === 'learner' && src?.learner !== undefined
          ? { learner: { ...src.learner, quotes: [] } }
          : {}),
      };
      if (src?.anchor !== undefined) b.anchor = src.anchor;
      if (op.follow === true && s.cursor.anchor !== undefined) b.anchor = s.cursor.anchor;
      s.blocks.delete(op.id);
      s.blocks.set(op.id, b);
      attach(s, op.id, op);
      if (op.follow === true) s.cursor = { ...s.cursor, parent: b.parent, after: op.id };
      return;
    }
    case 'content': {
      const b = s.blocks.get(op.id);
      if (b === undefined) return;
      b.content = { hash: op.hash, ...(op.ext !== undefined ? { ext: op.ext } : {}) };
      if (op.kind !== undefined && b.kind !== 'learner' && b.kind !== 'group') b.kind = op.kind;
      b.version += 1;
      b.versions.push({ ...b.content, line });
      b.line = line;
      return;
    }
    case 'move': {
      const b = s.blocks.get(op.id);
      if (b === undefined) return;
      detach(s, op.id);
      delete b.removed;
      delete b.into;
      attach(s, op.id, op);
      b.line = line;
      return;
    }
    case 'remove': {
      const b = s.blocks.get(op.id);
      if (b === undefined) return;
      removeBlock(s, op.id);
      if (op.into !== undefined) b.into = op.into;
      b.line = line;
      return;
    }
    case 'set': {
      const b = s.blocks.get(op.id);
      if (b === undefined) return;
      if (op.title !== undefined) {
        if (op.title === '') delete b.title;
        else b.title = op.title;
      }
      if (op.collapsed !== undefined) {
        if (op.collapsed) b.collapsed = true;
        else delete b.collapsed;
      }
      if (op.layout !== undefined) {
        if (op.layout === 'row') b.layout = 'row';
        else delete b.layout;
      }
      b.line = line;
      return;
    }
    case 'asset':
      if (op.hash === null) s.assets.delete(op.path);
      else s.assets.set(op.path, { hash: op.hash, line });
      return;
  }
}

/** 名字是不是学习者的一句话（程序起的）。 */
export function isLearnerId(id: string): boolean {
  return /^L\d+(?:\.\d+)?$/.test(id);
}

/** 学习者的话给人看的那一行“选中了哪里”。 */
export function quoteLabel(q: MessageQuote): string {
  if (q.component !== undefined) return `组件「${q.component}」`;
  const t = (q.text ?? '').replace(/\s+/g, ' ').trim();
  const short = t.length > 60 ? `${t.slice(0, 40)}……${t.slice(-12)}` : t;
  return `『${short}』`;
}

/** 接着 x 说的话排在哪一块后面：x 本身，或 x 后面的兄弟里、接着 x 说过的最靠后的那一块。 */
function threadEnd(s: PageState, x: string): string {
  const b = s.blocks.get(x);
  if (b === undefined) return x;
  const list = childrenOf(s, b.parent);
  let end = x;
  const under = (id: string) => {
    const seen = new Set<string>();
    let a = s.blocks.get(id)?.anchor;
    while (a !== undefined && !seen.has(a)) {
      if (a === x) return true;
      seen.add(a);
      a = s.blocks.get(a)?.anchor;
    }
    return false;
  };
  for (let i = list.indexOf(x) + 1; i < list.length; i++) {
    const id = list[i] ?? '';
    if (under(id)) end = id;
  }
  return end;
}

/** 学习者说了一句：放上页面（选中恰好一块说的放在那块的讨论后面，否则放在最后），这一轮从它后面接。 */
function learnerSays(
  s: PageState,
  line: number,
  info: LearnerInfo,
  anchor: string | undefined,
  id = `L${String(line)}`,
): void {
  const at = anchor !== undefined && onPage(s, anchor) ? anchor : undefined;
  const parent = at !== undefined ? (s.blocks.get(at)?.parent ?? '') : '';
  const after = at !== undefined ? threadEnd(s, at) : (s.root.at(-1) ?? null);
  const content: BlockContent = {};
  s.blocks.set(id, {
    id,
    kind: 'learner',
    content,
    version: 1,
    versions: [{ line }],
    parent,
    children: [],
    ...(at !== undefined ? { anchor: at } : {}),
    created: line,
    line,
    learner: info,
  });
  if (at === undefined) s.root.push(id);
  else attach(s, id, { parent, after });
  s.cursor = { parent, after: id, anchor: id };
}

/** 按行号重放：until 之前（不含）的页面。非块页面会话返回空页面。 */
export function pageState(records: NumberedRecord[], until = Infinity): PageState {
  const opened = records[0]?.record;
  if (opened?.type !== 'session_opened' || !isPageLoop(opened.page)) return emptyPage();
  const r = new PageReplay(emptyPage(), true);
  for (const x of records) {
    if (x.line >= until) break;
    r.apply(x.line, x.record);
  }
  return r.state;
}

/** 一条一条施加正本记录（改动标记要在每一步之间看位置）。 */
export class PageReplay {
  private opening: boolean;
  constructor(
    readonly state: PageState,
    fresh: boolean,
  ) {
    this.opening = fresh;
  }

  apply(line: number, r: LogRecord): void {
    const s = this.state;
    switch (r.type) {
      case 'thread_message':
        // 开场那条：只把照抄带来的学习者原话放上页面，主对话的交代不给学习者看
        if (this.opening) {
          for (const [i, c] of (r.cited ?? []).entries()) {
            const id = `L${String(line)}.${String(i + 1)}`;
            learnerSays(s, line, { line, at: c.at, original: c.text }, undefined, id);
          }
        }
        this.opening = false;
        // 不是他说话引起的一轮：接在页面最后
        s.cursor = { parent: '', after: s.root.at(-1) ?? null };
        return;
      case 'user_message': {
        this.opening = false;
        const blocksQuoted = new Set(
          (r.quotes ?? []).flatMap((q) => (q.block !== undefined ? [q.block] : [])),
        );
        const one = blocksQuoted.size === 1 ? [...blocksQuoted][0] : undefined;
        learnerSays(
          s,
          line,
          {
            line,
            at: r.at,
            original: r.text,
            ...(r.quotes !== undefined && r.quotes.length > 0
              ? { quotes: r.quotes.map(quoteLabel) }
              : {}),
            ...(r.images !== undefined && r.images.length > 0 ? { images: r.images } : {}),
          },
          one,
        );
        return;
      }
      case 'component_action':
        if (r.awaited && r.state !== true) {
          learnerSays(
            s,
            line,
            { line, at: r.at, original: r.text, op: r.component },
            s.blocks.has(r.component) ? r.component : undefined,
          );
        }
        return;
      case 'message_edited': {
        if (r.by !== 'learner') return;
        const b = s.blocks.get(`L${String(r.line)}`);
        if (b?.learner !== undefined) {
          b.learner = { ...b.learner, original: r.text };
          b.content = {};
          b.version += 1;
          b.versions.push({ line });
          b.line = line;
        }
        // 改之前那半截回答不再显示
        for (const x of [...s.blocks.values()]) {
          if (x.created > r.line && x.kind !== 'learner' && x.removed !== true) {
            removeBlock(s, x.id);
          }
        }
        if (b !== undefined) s.cursor = { parent: b.parent, after: b.id, anchor: b.id };
        return;
      }
      case 'page_ops':
        for (const op of r.ops) applyOp(s, op, line);
        return;
      default:
        return;
    }
  }
}

/** 学习者最后一次说话（或做了要回应的操作、改了刚发的话）在哪一行；没有 = 0。 */
export function lastLearnerLine(records: NumberedRecord[]): number {
  let last = 0;
  for (const { line, record: r } of records) {
    if (
      r.type === 'user_message' ||
      (r.type === 'component_action' && r.awaited && r.state !== true) ||
      (r.type === 'message_edited' && r.by === 'learner')
    ) {
      last = line;
    }
  }
  return last;
}

// ───────────── 给小窗的样子 ─────────────

export interface BlockView {
  id: string;
  kind: BlockKind;
  version: number;
  content: BlockContent;
  title?: string;
  collapsed?: boolean;
  layout?: 'row';
  children?: string[];
  learner?: LearnerInfo & { revised: boolean };
  /** 这一轮接在学习者那句话后面的回应本身（不标改动）。 */
  reply?: true;
}

export interface PageView {
  root: string[];
  blocks: Record<string, BlockView>;
  assets: Record<string, string>;
  /** 这一轮接下来没写位置的块接在哪（正在写的块显示在这里）。 */
  cursor: { parent: string; after: string | null };
}

/** 页面上现在看得到的块（从页面本身往下走）。 */
export function pageView(s: PageState, reply: ReadonlySet<string> = new Set()): PageView {
  const blocks: Record<string, BlockView> = {};
  const walk = (ids: string[]) => {
    for (const id of ids) {
      const b = s.blocks.get(id);
      if (b === undefined || b.removed === true || blocks[id] !== undefined) continue;
      blocks[id] = {
        id,
        kind: b.kind,
        version: b.version,
        content: b.content,
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.collapsed === true ? { collapsed: true } : {}),
        ...(b.layout !== undefined ? { layout: b.layout } : {}),
        ...(b.kind === 'group' ? { children: b.children.filter((c) => s.blocks.has(c)) } : {}),
        ...(b.learner !== undefined
          ? {
              learner: {
                ...b.learner,
                revised: b.content.hash !== undefined || b.content.text !== undefined,
              },
            }
          : {}),
        ...(reply.has(id) ? { reply: true as const } : {}),
      };
      if (b.kind === 'group') walk(b.children);
    }
  };
  walk(s.root);
  return {
    root: s.root.filter((id) => blocks[id] !== undefined),
    blocks,
    assets: Object.fromEntries([...s.assets].map(([p, a]) => [p, a.hash])),
    cursor: { parent: s.cursor.parent, after: s.cursor.after },
  };
}

// ───────────── 改动标记（块页面 §5「变化可察觉」）─────────────

export interface PageMark {
  id: string;
  label: 'new' | 'changed' | 'moved' | 'merged';
  /** 最后一次改它的那一行。 */
  line: number;
  /** 改之前（学习者上次说话时）的内容：文字块标到段、对比用。 */
  before?: BlockContent;
  compare?: true;
}

/** 学习者上次说话之后拿掉的块：原处留一行。 */
export interface PageGone {
  id: string;
  parent: string;
  after: string | null;
  what: string;
}

export interface PageChanges {
  marks: PageMark[];
  gone: PageGone[];
  /** 这一轮接在他那句话后面的回应本身。 */
  reply: Set<string>;
}

/** 学习者上次说话之后模型改过、挪过、放到别处的块（这一轮的回应本身不标）与拿掉的块。 */
export function pageChanges(records: NumberedRecord[]): PageChanges {
  const opened = records[0]?.record;
  const marks = new Map<string, PageMark>();
  const gone = new Map<string, PageGone>();
  const reply = new Set<string>();
  if (opened?.type !== 'session_opened' || !isPageLoop(opened.page)) {
    return { marks: [], gone: [], reply };
  }
  const from = lastLearnerLine(records);
  const before = pageState(records, from + 1);
  const was = (id: string) => onPage(before, id);
  const replay = new PageReplay(pageState(records, from + 1), from === 0);
  const s = replay.state;
  const what = (id: string) => {
    const b = s.blocks.get(id);
    if (b === undefined) return id;
    if (b.learner !== undefined) {
      const t = b.learner.original.replace(/\s+/g, ' ').trim();
      return `『${t.length > 24 ? `${t.slice(0, 24)}…` : t}』`;
    }
    return b.title ?? id;
  };
  for (const { line, record: r } of records) {
    if (line <= from) continue;
    if (r.type !== 'page_ops') {
      replay.apply(line, r);
      continue;
    }
    for (const op of r.ops) {
      if (op.op === 'asset') {
        applyOp(s, op, line);
        continue;
      }
      const id = op.id;
      const prior = marks.get(id);
      if (op.op === 'insert') {
        if (op.follow === true) reply.add(id);
        // 放进这一轮新建的组里：组标了“新”就够了
        else if (op.parent === '' || marks.get(op.parent)?.label !== 'new')
          marks.set(id, { id, label: 'new', line });
      } else if (op.op === 'remove') {
        if (was(id) && onPage(s, id)) {
          const b = s.blocks.get(id);
          const list = childrenOf(s, b?.parent ?? '');
          const i = list.indexOf(id);
          gone.set(id, {
            id,
            parent: b?.parent ?? '',
            after: list[i - 1] ?? null,
            what: op.into !== undefined ? `${what(id)}（并进了 ${op.into}）` : what(id),
          });
        }
        marks.delete(id);
        if (op.into !== undefined && was(op.into) && marks.get(op.into)?.label !== 'new') {
          marks.set(op.into, {
            id: op.into,
            label: 'merged',
            line,
            ...beforeOf(before, op.into),
            ...(r.compare === true ? { compare: true as const } : {}),
          });
        }
      } else if (op.op === 'move') {
        gone.delete(id);
        if (reply.has(id) && op.parent === s.cursor.parent) {
          // 在回应里调整先后，仍是回应
        } else if (
          prior === undefined &&
          op.parent !== '' &&
          marks.get(op.parent)?.label === 'new'
        ) {
          // 收进这一轮新建的组：组本身标“新”，里面挪进去的不再逐块标，免得“别处改了 N 处”数成一大串
        } else if (was(id) && prior === undefined) {
          marks.set(id, { id, label: 'moved', line });
        } else if (reply.has(id)) {
          reply.delete(id);
          marks.set(id, { id, label: 'new', line });
        }
      } else if (was(id) && !reply.has(id)) {
        // content / set：以前就在页面上的才算“改过”
        if (prior?.label !== 'new' && prior?.label !== 'merged') {
          marks.set(id, {
            id,
            label: 'changed',
            line,
            ...beforeOf(before, id),
            ...(r.compare === true || prior?.compare === true ? { compare: true as const } : {}),
          });
        } else if (prior.label === 'merged' && r.compare === true) prior.compare = true;
      }
      applyOp(s, op, line);
    }
  }
  return {
    marks: [...marks.values()].filter((m) => onPage(s, m.id)),
    gone: [...gone.values()].filter((g) => !onPage(s, g.id)),
    reply,
  };
}

function beforeOf(s: PageState, id: string): { before?: BlockContent } {
  const b = s.blocks.get(id);
  if (b === undefined || (b.kind !== 'md' && b.kind !== 'learner')) return {};
  if (b.learner !== undefined && b.content.hash === undefined && b.content.text === undefined) {
    return { before: { text: b.learner.original } };
  }
  return { before: b.content };
}

// ───────────── 正在写的块（块页面 §3「边写边显示」）─────────────

/** 正在写的一块：新增的放在 parent / after，整块改写的盖在 replaces 上。 */
export interface PageDraft {
  key: string;
  kind: 'md' | 'html' | 'image';
  text: string;
  parent: string;
  after: string | null;
  replaces?: string;
}

/**
 * 从还没写完的页面工具参数里认出正在写的块。只认新增与整块改写的 content（目标写在内容前面，所以内容还没写完就知道
 * 往哪放）；位置按现在的页面算，没写位置的从这一轮写到的地方一块接一块。
 */
export function pageDrafts(s: PageState, calls: { key: string; json: string }[]): PageDraft[] {
  const out: PageDraft[] = [];
  let cursor = { parent: s.cursor.parent, after: s.cursor.after };
  const known = (id: unknown): id is string =>
    typeof id === 'string' && (s.blocks.has(id) || out.some((d) => d.key.endsWith(`#${id}`)));
  for (const call of calls) {
    const input = parsePartialJson(call.json);
    if (typeof input !== 'object' || input === null) continue;
    const ops = (input as { ops?: unknown }).ops;
    if (!Array.isArray(ops)) continue;
    ops.forEach((raw: unknown, i) => {
      if (typeof raw !== 'object' || raw === null) return;
      const o = raw as Record<string, unknown>;
      const text = typeof o.content === 'string' ? o.content : undefined;
      const kind = o.kind === 'html' ? 'html' : o.kind === 'image' ? 'image' : 'md';
      const id = typeof o.id === 'string' ? o.id : '';
      if (o.op === 'insert' && o.kind !== 'group') {
        let pos: { parent: string; after: string | null } | undefined;
        if (known(o.after)) {
          const parent = s.blocks.get(o.after)?.parent ?? cursor.parent;
          pos = { parent, after: o.after };
        } else if (known(o.before)) {
          const b = s.blocks.get(o.before);
          const list = childrenOf(s, b?.parent ?? '');
          pos = { parent: b?.parent ?? '', after: list[list.indexOf(o.before) - 1] ?? null };
        } else if (typeof o.into === 'string' && (o.into === PAGE_ROOT_NAME || known(o.into))) {
          const parent = o.into === PAGE_ROOT_NAME ? '' : o.into;
          pos = { parent, after: childrenOf(s, parent).at(-1) ?? null };
        }
        const key = `${call.key}:${String(i)}#${id}`;
        const at = pos ?? cursor;
        if (pos === undefined) cursor = { parent: cursor.parent, after: key };
        if (text !== undefined) out.push({ key, kind, text, parent: at.parent, after: at.after });
        return;
      }
      if (o.op === 'replace' && text !== undefined && s.blocks.has(id)) {
        const b = s.blocks.get(id);
        out.push({
          key: `${call.key}:${String(i)}#~${id}`,
          kind: b?.kind === 'html' ? 'html' : b?.kind === 'image' ? 'image' : 'md',
          text,
          parent: b?.parent ?? '',
          after: id,
          replaces: id,
        });
      }
    });
  }
  return out;
}

/**
 * 读还没写完的 JSON：把没关上的字符串、数组、对象补上再解析；补不上就退到前一个逗号或括号再试。读不出返回 undefined。
 */
export function parsePartialJson(text: string): unknown {
  const bounds: number[] = [];
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === ',') bounds.push(i);
    else if (c === '{' || c === '[') bounds.push(i + 1);
  }
  const tries = [text.length, ...bounds.reverse()];
  for (const cut of tries.slice(0, 6)) {
    const closed = closeJson(text.slice(0, cut));
    if (closed === undefined) continue;
    try {
      return JSON.parse(closed);
    } catch {
      // 这样补还不是合法的 JSON：退一步再试
    }
  }
  return undefined;
}

function closeJson(t: string): string | undefined {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const c of t) {
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') stack.pop();
  }
  let out = t;
  if (inStr) {
    out = out.replace(/\\u[0-9a-fA-F]{0,3}$/, '');
    if (esc && out.endsWith('\\')) out = out.slice(0, -1);
    out += '"';
  }
  out = out.trimEnd();
  if (out.endsWith(',')) out = out.slice(0, -1);
  if (out.endsWith(':')) out += 'null';
  if (out === '') return undefined;
  return out + stack.reverse().join('');
}

// ───────────── 小窗（底座）↔ 界面 ─────────────

/** 界面递给小窗的话（都带 studium: 1）。 */
export type PageFrameIn =
  /** 页面现在的样子；lines = 自上次以来新生效的页面操作在哪几行（画好后各回一个 applied）；editable = 学习者能改的那句。 */
  | { kind: 'tree'; view: PageView; lines: number[]; editable?: number }
  | { kind: 'marks'; marks: PageMark[]; gone: PageGone[] }
  | { kind: 'draft'; drafts: PageDraft[]; running: boolean }
  /** 滚到这一块（搜索给 text：在块里找这段字）。 */
  | { kind: 'reveal'; id: string; text?: string }
  | { kind: 'restore-scroll'; y: number }
  /** size = 界面的文字大小（px，外观页里调的），页面跟着按比例变。 */
  | { kind: 'theme'; dark: boolean; size?: number }
  /** 学习结束或在看旧的：不再递操作。 */
  | { kind: 'live'; live: boolean };

/** 小窗递给界面的话。 */
export type PageFrameOut =
  | { kind: 'ready' }
  | { kind: 'scroll'; y: number }
  | { kind: 'applied'; line: number; errors: string[] }
  | { kind: 'error'; message: string; block?: string; version?: number }
  | { kind: 'action'; text: string; wait: boolean; from?: string }
  | { kind: 'state'; text: string; from?: string }
  /** 学习者选中了一段（选区没了时 text 为空）。 */
  | {
      kind: 'select';
      text: string;
      block?: string;
      version?: number;
      before?: string;
      after?: string;
    }
  | { kind: 'select-end' }
  | { kind: 'cite'; material: string; file: string; from: number; to: number }
  /** 学习者在页面上改了刚发的那句（停下后的最后一句）。 */
  | { kind: 'edit-last'; text: string };

export function pageFrameOut(data: unknown): PageFrameOut | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.studium !== 1 || typeof m.kind !== 'string') return undefined;
  if (m.kind === 'scroll' && (typeof m.y !== 'number' || !Number.isFinite(m.y) || m.y < 0))
    return undefined;
  return m as unknown as PageFrameOut;
}

export function pageFrameIn(data: unknown): PageFrameIn | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.studium !== 1 || typeof m.kind !== 'string') return undefined;
  if (m.kind === 'restore-scroll' && (typeof m.y !== 'number' || !Number.isFinite(m.y) || m.y < 0))
    return undefined;
  return m as unknown as PageFrameIn;
}

/** 按指纹取内容的地址（相对这次学习的根 …/<钥>/）：带扩展名，服务按它定类型。 */
export function hashPath(c: BlockContent, kind: BlockKind): string | undefined {
  if (c.hash === undefined) return undefined;
  const ext = c.ext ?? (kind === 'html' ? '.html' : kind === 'image' ? '.svg' : '.md');
  return `~h/${c.hash}${ext}`;
}
