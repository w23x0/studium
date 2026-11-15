// 标准学习环境（W23，`docs/设计/会话/学习对话.md` §11）：一次学习一棵页面文件树。程序在模型上下文外管身份（路径）与
// 版本（正本行号）：每次改动记一行 page_change（改了哪些路径、各自的新内容指纹），内容按指纹另存。本文件是核心、
// 界面、浏览器里的底座共用的纯函数与形状：按行号重放、页面上的表（pageFlow，W25）、该给学习者标哪些改动、路径检查、
// 小窗与界面之间的话。
import type { MessageQuote, NumberedRecord } from './records.ts';
import type { MessageImage } from './protocol-images.ts';

/** 页面工具的名字（英文，接口只认英文）。 */
export const PAGE_TOOLS = {
  read: 'page_read',
  write: 'page_write',
  edit: 'page_edit',
  remove: 'page_delete',
} as const;

/** 入口文件：不能删。 */
export const PAGE_ENTRY = 'index.html';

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
  if (p.startsWith('/')) return { error: `页面路径要写相对的（如 内容/受力.md）：${p}` };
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

export interface PageFileAt {
  hash: string;
  /** 最后改它的那一行。 */
  line: number;
}

/** 按行号放一遍：until 之前（不含）有哪些页面文件、各是哪份内容；隐藏的模型话保留最后有效的展示版本。 */
export function pageFiles(records: NumberedRecord[], until = Infinity): Map<string, PageFileAt> {
  const files = new Map<string, PageFileAt>();
  const messages = new Set<string>();
  for (const { line, record: r } of records) {
    if (line >= until) break;
    if (r.type === 'assistant_message' && r.text.trim() !== '') messages.add(sayPath(line));
    if (r.type !== 'page_change') continue;
    for (const f of r.files) {
      // 旧 page_delete 把模型话记成文件删除，含义仍是隐藏；编辑过的内容不能因此退回最初的原话。
      if (f.hash === null) {
        if (!messages.has(f.path)) files.delete(f.path);
      } else files.set(f.path, { hash: f.hash, line });
    }
  }
  return files;
}

/** 学习者最后一次说话（或在页面上做了要回应的操作、改了刚发的话）在哪一行；没有 = 0。 */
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

/** 学习者看的名字：去掉 内容/ 与扩展名（index.html、style.css 写成版式、样式）。 */
export function pageLabel(path: string): string {
  if (path === PAGE_ENTRY) return '版式';
  if (path === 'style.css') return '样式';
  if (sayLine(path) !== undefined) return '它说的话';
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

// ───────────── 页面上的各项（统一学习环境，W25 试验中）─────────────
// 学习者眼前只有一份页面，上面三样东西地位相同：学习对话直接写的每段话、内容文件、学习者的话。它们的先后是一张表（每项
// 插在谁后面），由 pageFlow 从正本算出来，底座画在 <studium-flow> 里；时间只决定默认插在哪：
// · 学习者的话：选中了恰好一处、那处是表里的一项 → 插在那一项后面（之前已经接着那一项说的对话之后）；别的情况在最后。
// · 这一轮的输出（直接写的话、没指定位置的新内容文件）从他这句话后面一项接一项；别的对话发来的一轮接在最后。
// · 模型指定了位置（page_change.after）：插在 / 挪到那一项后面，不影响后面直接写的话落在哪。
// 直接写的每段话在页面上是 `对话/<行号>.md`：没改过时内容取正本那条 assistant_message，改过才另存成页面文件，删了不显示。
// 学习者的话叫 L<行号>（开场照抄带来的几句叫 L<行号>.<序号>）：原话照样显示，模型能挪、能从页面上拿掉（unplace），不能改。
// 正本都不动。

/** 学习对话直接写的话在页面上的目录。 */
export const PAGE_SAY_DIR = '对话';

/** 第 line 行那段话在页面上的路径。 */
export function sayPath(line: number): string {
  return `${PAGE_SAY_DIR}/${String(line)}.md`;
}

/** 路径是不是某段直接写的话；是就返回那一行。 */
export function sayLine(path: string): number | undefined {
  const m = /^对话\/(\d+)\.md$/.exec(path);
  return m?.[1] !== undefined ? Number(m[1]) : undefined;
}

/** 学习者那句话在页面上的名字（开场照抄带来的几句带序号）。 */
export function learnerName(line: number, index?: number): string {
  return index === undefined ? `L${String(line)}` : `L${String(line)}.${String(index + 1)}`;
}

/** 名字是不是学习者的一句话。 */
export function isLearnerName(name: string): boolean {
  return /^L\d+(?:\.\d+)?$/.test(name);
}

/** 能接进表里的文件怎么画：md = <studium-md>，include = <studium-include>，img = <img>；别的（脚本、数据、样式）不接。 */
export function flowShape(path: string): 'md' | 'include' | 'img' | undefined {
  const ext = pageExt(path);
  if (ext === '.md') return 'md';
  if (ext === '.html') return 'include';
  if (ext === '.svg' || PAGE_TYPES[ext]?.binary === true) return 'img';
  return undefined;
}

/** 页面上的一项。name 在一次学习里唯一、不变（模型用它指位置，底座靠它认同一项，不重画）。 */
export type PageFlowItem = (
  | {
      kind: 'learner';
      line: number;
      text: string;
      /** 他是选中哪几处说的（已写成给人看的一行）。 */
      quotes?: string[];
      images?: MessageImage[];
      /** 在页面 / 组件上的操作（谁发的）。 */
      op?: string;
      /** 学习对话整理过的样子（W17）。 */
      tidied?: string;
    }
  | {
      kind: 'say';
      line: number;
      path: string;
      /** 正本里那段话；file = true 时页面上已经另存了一份（以页面文件为准）。 */
      text: string;
      file: boolean;
    }
  | { kind: 'file'; line: number; path: string }
) & {
  name: string;
  /** 这一轮接在他那句话后面的那一串（回应本身，不标改动）。 */
  reply?: true;
};

/** 页面上的表：各项从上到下，和这一轮接下来的输出接在哪。 */
export interface PageFlow {
  items: PageFlowItem[];
  /** 这一轮接下来的输出（含正在写的那段话）接在哪一项后面；没有 = 最后。 */
  tail?: string;
  /**
   * 学习者上次说话之后从页面上拿掉的项（删了、拿出表）：原来在哪一项后面（没有 = 最前面）、是什么。只给底座在原处留一行
   * “这里拿掉了…”，让只删不写的改动也找得到；不是表里的项，他下次说话就没了。
   */
  gone?: { name: string; after?: string; what: string }[];
}

function quoteLine(q: MessageQuote): string {
  if (q.component !== undefined) return `组件「${q.component}」`;
  const t = (q.text ?? '').replace(/\s+/g, ' ').trim();
  const short = t.length > 60 ? `${t.slice(0, 40)}……${t.slice(-12)}` : t;
  const where = q.file !== undefined && sayLine(q.file) === undefined ? pageLabel(q.file) : '';
  return `${where !== '' && q.file !== PAGE_ENTRY ? `${where}：` : ''}『${short}』`;
}

/**
 * 从正本算页面上的表（规则见本节开头）。学习者改了刚发的那句：显示改后的，改之前那半截回答不再显示（同旧对话栏）。
 * W23 开的旧对话没有 place / after，就是他的话和直接写的话按先后一项接一项。
 */
export function pageFlow(records: NumberedRecord[]): PageFlow {
  return replayPage(records).flow;
}

/** 消息的身份与有效展示内容独立于可见性；隐藏后仍可按原名读取、挪回，学习者话仍不可改。 */
export function pageMessage(records: NumberedRecord[], name: string): PageFlowItem | undefined {
  return replayPage(records).messages.get(name);
}

function replayPage(records: NumberedRecord[]): {
  flow: PageFlow;
  messages: Map<string, PageFlowItem>;
} {
  const tidied = new Map<number, string>();
  for (const { record: r } of records) if (r.type === 'message_tidied') tidied.set(r.line, r.text);
  const order: string[] = [];
  const items = new Map<string, PageFlowItem>();
  /** 一项是接着哪一项说的（学习者选中那一项说的话、和那一轮的回应）。 */
  const thread = new Map<string, string>();
  /** 页面文件现在有没有（null = 删了）。 */
  const state = new Map<string, string | null>();
  let tail: string | undefined;
  let reply = new Set<string>();
  let anchor: string | undefined;
  let opening = true;
  /** 学习者上次说话之后拿掉的项：原来在哪一项后面、是什么。 */
  let gone = new Map<string, { after: string | undefined; what: string }>();
  const what = (name: string): string => {
    const it = items.get(name);
    if (it === undefined || it.kind === 'file') return pageLabel(name);
    const t = it.text.replace(/\s+/g, ' ').trim();
    return `『${t.length > 24 ? `${t.slice(0, 24)}…` : t}』`;
  };

  const put = (name: string, after: string | undefined) => {
    if (name === after) return;
    gone.delete(name);
    const i = order.indexOf(name);
    if (i >= 0) order.splice(i, 1);
    const j = after === undefined ? -1 : order.indexOf(after);
    if (j < 0) order.push(name);
    else order.splice(j + 1, 0, name);
  };
  /** 从表里去掉一项；trace = 是学习对话这一轮拿掉的，原处留个记号。 */
  const remove = (name: string, trace: boolean) => {
    const i = order.indexOf(name);
    if (i < 0) return;
    order.splice(i, 1);
    const prev = order[i - 1];
    if (tail === name) tail = prev;
    // 这一轮才放上、又拿掉的（回应那一串里的）不留记号
    if (trace && !reply.has(name)) gone.set(name, { after: prev, what: what(name) });
    for (const g of gone.values()) if (g.after === name) g.after = prev;
    reply.delete(name);
  };
  const under = (name: string, x: string) => {
    let t = thread.get(name);
    const seen = new Set<string>();
    while (t !== undefined && !seen.has(t)) {
      if (t === x) return true;
      seen.add(t);
      t = thread.get(t);
    }
    return false;
  };
  /** 挪进自己的回应里时，断开通回自己的旧归属，再采用新位置的归属；旧记录重放也同样处理。 */
  const relate = (name: string, parent: string | undefined) => {
    thread.delete(name);
    if (parent === undefined || parent === name) return;
    const seen = new Set<string>();
    let t: string | undefined = parent;
    while (t !== undefined) {
      const next = thread.get(t);
      if (next === name || seen.has(t)) {
        thread.delete(t);
        break;
      }
      seen.add(t);
      t = next;
    }
    thread.set(name, parent);
  };
  /**
   * 接着 x 说的话插在哪一项后面：x 本身，或之前已经接着 x 说的那些里最靠后的一项。不要求它们紧挨着 x：
   * 模型在 x 后面直接放过别的内容时，也不把新的问答插到旧问答前面。
   */
  const threadEnd = (x: string) => {
    let end = order.indexOf(x);
    for (let i = end + 1; i < order.length; i++) if (under(order[i] ?? '', x)) end = i;
    return order[end];
  };
  const learnerTurn = (it: PageFlowItem, at: string | undefined) => {
    items.set(it.name, it);
    put(it.name, at === undefined ? undefined : threadEnd(at));
    relate(it.name, at);
    tail = it.name;
    reply = new Set();
    gone = new Map();
    anchor = at;
  };
  const chain = (name: string) => {
    put(name, tail);
    tail = name;
    reply.add(name);
    if (anchor !== undefined && !thread.has(name)) relate(name, anchor);
  };

  for (const { line, record: r } of records) {
    switch (r.type) {
      case 'thread_message':
        // 开场那条（主对话开这次学习时发来的）：只取照抄带来的学习者原话，主对话的交代不给学习者看
        if (opening) {
          for (const [i, c] of (r.cited ?? []).entries()) {
            const name = learnerName(line, i);
            items.set(name, { kind: 'learner', name, line, text: c.text });
            put(name, undefined);
          }
          reply = new Set();
        }
        // 不是他说话引起的一轮：接在最后
        tail = order.at(-1);
        anchor = undefined;
        opening = false;
        break;
      case 'user_message': {
        opening = false;
        const t = tidied.get(line);
        const q = r.quotes?.length === 1 ? r.quotes[0]?.file : undefined;
        learnerTurn(
          {
            kind: 'learner',
            name: learnerName(line),
            line,
            text: r.text,
            ...(r.images !== undefined && r.images.length > 0 ? { images: r.images } : {}),
            ...(r.quotes !== undefined && r.quotes.length > 0
              ? { quotes: r.quotes.map(quoteLine) }
              : {}),
            ...(t !== undefined ? { tidied: t } : {}),
          },
          q !== undefined && order.includes(q) ? q : undefined,
        );
        break;
      }
      case 'component_action':
        if (r.awaited && r.state !== true) {
          learnerTurn(
            {
              kind: 'learner',
              name: learnerName(line),
              line,
              text: r.text,
              op: r.component,
            },
            undefined,
          );
        }
        break;
      case 'assistant_message':
        if (r.text.trim() !== '') {
          const path = sayPath(line);
          items.set(path, { kind: 'say', name: path, line, path, text: r.text, file: false });
          chain(path);
        }
        break;
      case 'message_edited': {
        if (r.by !== 'learner') break;
        const name = learnerName(r.line);
        const it = items.get(name);
        if (it?.kind === 'learner') items.set(name, { ...it, text: r.text });
        for (const n of [...order]) {
          const x = items.get(n);
          if (x?.kind === 'say' && x.line > r.line) remove(n, false);
        }
        tail = order.includes(name) ? name : order.at(-1);
        reply = new Set();
        gone = new Map();
        anchor = thread.get(name);
        break;
      }
      case 'page_change': {
        for (const f of r.files) {
          // 兼容旧记录：模型话的删除只影响可见性，保留此前改过的展示内容。
          if (f.hash !== null || items.get(f.path)?.kind !== 'say') state.set(f.path, f.hash);
          if (f.hash === null) remove(f.path, r.by === 'model');
        }
        let after = r.after !== undefined && order.includes(r.after) ? r.after : undefined;
        for (const p of r.place ?? []) {
          if (!items.has(p)) {
            if (isLearnerName(p) || sayLine(p) !== undefined || flowShape(p) === undefined)
              continue;
            items.set(p, { kind: 'file', name: p, line, path: p });
          }
          if (after === undefined) {
            chain(p);
            continue;
          }
          // 指定了位置：插在那一项后面；那一项正好在这一轮的那一串里，就也算那一串。
          // 归属跟着位置走：和它前面那一项接着同一项说（都没有就不属于谁），以后再接着那一项说的话排在它后面
          const inChain = reply.has(after);
          const group = thread.get(after);
          put(p, after);
          relate(p, group);
          if (inChain) {
            reply.add(p);
            if (tail === after) tail = p;
          } else reply.delete(p);
          after = p;
        }
        for (const p of r.unplace ?? []) remove(p, r.by === 'model');
        break;
      }
      default:
        break;
    }
  }
  const messages = new Map<string, PageFlowItem>();
  for (const [name, it] of items) {
    if (it.kind === 'say')
      messages.set(name, { ...it, file: typeof state.get(it.path) === 'string' });
    else if (it.kind === 'learner') messages.set(name, it);
  }
  const out = order.flatMap((name): PageFlowItem[] => {
    const it = messages.get(name) ?? items.get(name);
    if (it === undefined) return [];
    const mark = reply.has(name) ? { reply: true as const } : {};
    if (it.kind === 'file' && typeof state.get(it.path) !== 'string') return [];
    return [{ ...it, ...mark }];
  });
  const names = new Set(out.map((it) => it.name));
  const end = tail !== undefined && names.has(tail) ? tail : out.at(-1)?.name;
  const left = [...gone].flatMap(([name, g]) =>
    names.has(name)
      ? []
      : [
          {
            name,
            what: g.what,
            ...(g.after !== undefined && names.has(g.after) ? { after: g.after } : {}),
          },
        ],
  );
  return {
    flow: {
      items: out,
      ...(end !== undefined ? { tail: end } : {}),
      ...(left.length > 0 ? { gone: left } : {}),
    },
    messages,
  };
}

/** 学习对话直接写的话，未另存展示版本时返回原话（隐藏后也可读）；已改过的由 pageFiles 读取。 */
export function sayText(records: NumberedRecord[], path: string): string | undefined {
  const it = pageMessage(records, path);
  return it?.kind === 'say' && !it.file ? it.text : undefined;
}

/**
 * 页面上的表怎么分进几个 <studium-flow>（底座画、page_read 列都用这一份）。froms 是页面上各个 <studium-flow> 的 from，
 * 按在文档里的先后（null = 没写）；names 是表里各项从上到下的名字。返回每一段画哪几项：
 * 没写 from 的从头起；写了的从那一项起；都到下一段的起点为止。from 指不到表里的项：这一段不画，里面的项并进前一段；
 * 起点相同的只认靠前的那一段；最靠前的起点之前的项也归它（不会有东西因此不显示）。
 */
export function flowSections(froms: (string | null)[], names: string[]): string[][] {
  const out = froms.map((): string[] => []);
  const starts = new Map<number, number>();
  froms.forEach((f, k) => {
    const s = f === null ? 0 : names.indexOf(f);
    if (s >= 0 && !starts.has(s)) starts.set(s, k);
  });
  if (froms.length > 0 && starts.size === 0) starts.set(0, 0);
  const sorted = [...starts].sort((a, b) => a[0] - b[0]);
  names.forEach((n, i) => {
    let owner = sorted[0]?.[1];
    for (const [s, k] of sorted) if (s <= i) owner = k;
    if (owner !== undefined) out[owner]?.push(n);
  });
  return out;
}

/** index.html 里各个 <studium-flow> 的 from（按先后；注释里的不算）。 */
export function flowFroms(html: string): (string | null)[] {
  const out: (string | null)[] = [];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<studium-flow\b([^>]*)>/gi)) {
    const v = /\bfrom\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1] ?? '');
    const f = (v?.[1] ?? v?.[2] ?? '').trim();
    out.push(f === '' ? null : f);
  }
  return out;
}

// ───────────── 改动标记（W25 §4）─────────────

/** 该给学习者标出的一处改动：学习者上次说话之后改过、又不是这一轮接在他那句话后面那一串里的。 */
export interface PageMark {
  /** 页面上的一项（路径，或学习者那句话的名字），或不在表里的页面文件（index.html、被引用的文件）。 */
  path: string;
  /** 这次回答里第一次改它的那一行（对比从这一行之前的样子算）。 */
  since: number;
  /** 最后一次改它的那一行。 */
  line: number;
  /** 删了，或从页面上拿掉了（页面上没有位置可标）。 */
  deleted: boolean;
  /** 学习对话要显示删掉的部分（这次回答里改它时给过 compare）。 */
  compare: boolean;
  /** 这次回答之前就在页面上（没有 = 新放上的）。 */
  existed: boolean;
  /** 内容没变，只挪了位置。 */
  moved?: true;
  /** 改前的样子不是页面文件（直接写的话第一次被改）：正本里那段原话。 */
  before?: string;
}

/** 学习者上次说话之后模型改过、挪过、新放到别处的（开场的起始工程与这一轮的回应本身不算），按第一次改的先后。 */
export function pageMarks(records: NumberedRecord[], flow = pageFlow(records)): PageMark[] {
  const from = lastLearnerLine(records);
  const before = pageFiles(records, from + 1);
  const reply = new Set(flow.items.flatMap((it) => (it.reply === true ? [it.name] : [])));
  const said = new Map<number, string>();
  const marks = new Map<string, PageMark & { changed: boolean }>();
  for (const { line, record: r } of records) {
    if (r.type === 'assistant_message') said.set(line, r.text);
    if (line <= from || r.type !== 'page_change' || r.by !== 'model') continue;
    const touch = (name: string, changed: boolean, deleted: boolean) => {
      const was = marks.get(name);
      const say = sayLine(name);
      marks.set(name, {
        path: name,
        since: was?.since ?? line,
        line,
        deleted,
        compare: (was?.compare ?? false) || r.compare === true,
        existed:
          was?.existed ??
          (isLearnerName(name) || (say !== undefined ? say < from : before.has(name))),
        changed: (was?.changed ?? false) || changed,
      });
    };
    for (const f of r.files) touch(f.path, true, f.hash === null);
    for (const p of r.place ?? []) touch(p, false, false);
    for (const p of r.unplace ?? []) touch(p, false, true);
  }
  return [...marks.values()].flatMap(({ changed, ...m }): PageMark[] => {
    // 回应那一串里这一轮新生成的不标；以前就在页面上、这一轮挪进来或改过的照标
    if (reply.has(m.path) && !m.existed) return [];
    const say = sayLine(m.path);
    const orig =
      say !== undefined && changed && !pageFiles(records, m.since).has(m.path)
        ? said.get(say)
        : undefined;
    return [
      {
        ...m,
        ...(m.existed && !changed ? { moved: true as const } : {}),
        ...(orig !== undefined ? { before: orig } : {}),
      },
    ];
  });
}

// ───────────── 小窗（底座）↔ 界面 ─────────────

/** 界面递给小窗的话（都带 studium: 1）。 */
export type PageFrameIn =
  /** 正本第 line 行改了这些文件：按改动局部刷新，刷新后回 applied。 */
  | { kind: 'apply'; line: number; paths: string[] }
  /** 现在该标出的改动（学习者一说话就是空的）；对比的“之前”由底座按 since 去取 at-<since>/。 */
  | { kind: 'marks'; marks: PageMark[] }
  /** 滚到用到这个文件的地方。 */
  | { kind: 'reveal'; path: string; text?: string }
  /** 返回学习时恢复阅读位置，仅用于本地界面连续性。 */
  | { kind: 'restore-scroll'; y: number }
  | { kind: 'theme'; dark: boolean }
  /** 学习结束或在看旧的：不再递操作。 */
  | { kind: 'live'; live: boolean }
  /** 页面上的表现在的样子（整份）；editable = 学习者能改的那句在哪一行（停下后的最后一句）。 */
  | { kind: 'flow'; flow: PageFlow; editable?: number }
  /** 学习对话正在写的那段话（还没记进正本）；running = 这一轮还在跑。 */
  | { kind: 'draft'; text: string; running: boolean };

/** 小窗递给界面的话。 */
export type PageFrameOut =
  | { kind: 'ready' }
  | { kind: 'scroll'; y: number }
  | { kind: 'applied'; line: number; errors: string[] }
  | { kind: 'error'; message: string; file?: string }
  | { kind: 'action'; text: string; wait: boolean; from?: string }
  | { kind: 'state'; text: string; from?: string }
  /** 学习者选中了一段（选区没了时 text 为空）。 */
  | { kind: 'select'; text: string; file?: string; before?: string; after?: string }
  /** 学习者在小窗里松开了鼠标 / 手指（选完了）。 */
  | { kind: 'select-end' }
  /** 学习者点了页面上的资料出处：请界面打开那段原文。 */
  | { kind: 'cite'; material: string; file: string; from: number; to: number }
  /** 学习者在页面上改了刚发的那句（停下后的最后一句）。 */
  | { kind: 'edit-last'; text: string };

/** 认出小窗递来的话；不是就 undefined。 */
export function pageFrameOut(data: unknown): PageFrameOut | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.studium !== 1 || typeof m.kind !== 'string') return undefined;
  if (m.kind === 'scroll' && (typeof m.y !== 'number' || !Number.isFinite(m.y) || m.y < 0))
    return undefined;
  return m as unknown as PageFrameOut;
}

/** 认出界面递来的话。 */
export function pageFrameIn(data: unknown): PageFrameIn | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.studium !== 1 || typeof m.kind !== 'string') return undefined;
  if (m.kind === 'restore-scroll' && (typeof m.y !== 'number' || !Number.isFinite(m.y) || m.y < 0))
    return undefined;
  return m as unknown as PageFrameIn;
}

/** 底座给页面的颜色变量（跟界面的浅色 / 深色；提示词 loop-env.md、起始工程的 style.css 用这几个名字）。 */
export const PAGE_COLORS = {
  light: { bg: '#ffffff', fg: '#141413', muted: '#73726c', border: '#e5e3da', accent: '#c96442' },
  dark: { bg: '#262624', fg: '#f5f4ed', muted: '#a6a39b', border: '#3e3d39', accent: '#d97757' },
};
