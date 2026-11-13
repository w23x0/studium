// 标准学习环境（W23，`docs/设计/会话/学习对话.md` §11）：一次学习一棵页面文件树。程序在模型上下文外管身份（路径）与
// 版本（正本行号）：每次改动记一行 page_change（改了哪些路径、各自的新内容指纹），内容按指纹另存。本文件是核心、
// 界面、浏览器里的底座共用的纯函数与形状：按行号重放、该给学习者标哪些改动、路径检查、小窗与界面之间的话。
import type { MessageQuote, NumberedRecord } from './records.ts';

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

/** 按行号放一遍：until 之前（不含）页面上有哪些文件、各是哪份内容。 */
export function pageFiles(records: NumberedRecord[], until = Infinity): Map<string, PageFileAt> {
  const files = new Map<string, PageFileAt>();
  for (const { line, record: r } of records) {
    if (line >= until) break;
    if (r.type !== 'page_change') continue;
    for (const f of r.files) {
      if (f.hash === null) files.delete(f.path);
      else files.set(f.path, { hash: f.hash, line });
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

/** 该给学习者标出的一处改动：学习者上次说话之后改过的文件。 */
export interface PageMark {
  path: string;
  /** 这次回答里第一次改它的那一行（对比从这一行之前的样子算）。 */
  since: number;
  /** 最后一次改它的那一行。 */
  line: number;
  /** 删了。 */
  deleted: boolean;
  /** 学习对话要对比（这次回答里改它时给过 compare）。 */
  compare: boolean;
  /** 这次回答之前就有（没有 = 新文件）。 */
  existed: boolean;
}

/** 学习者上次说话之后模型改过的文件（开场的起始工程不算），按第一次改的先后。 */
export function pageMarks(records: NumberedRecord[]): PageMark[] {
  const from = lastLearnerLine(records);
  const before = pageFiles(records, from + 1);
  const marks = new Map<string, PageMark>();
  for (const { line, record: r } of records) {
    if (line <= from || r.type !== 'page_change' || r.by !== 'model') continue;
    for (const f of r.files) {
      const was = marks.get(f.path);
      marks.set(f.path, {
        path: f.path,
        since: was?.since ?? line,
        line,
        deleted: f.hash === null,
        compare: (was?.compare ?? false) || r.compare === true,
        existed: was?.existed ?? before.has(f.path),
      });
    }
  }
  return [...marks.values()];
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

// ───────────── 对话流（统一学习环境，W25 试验中）─────────────
// 学习者眼前只有一份页面：他说的话、学习对话直接写的话、接进来的内容文件，按发生的先后排成一条“对话流”，由底座画在
// 页面的 <studium-flow> 里。学习对话直接写的每段话在页面上是一份 `对话/<行号>.md`：没改过时内容就是正本里那条
// assistant_message，改过（page_edit / page_write）才真存成页面文件，删了（page_delete）就不再显示。正本不动。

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

/** 能接进对话流的文件怎么画：md = <studium-md>，include = <studium-include>，img = <img>；别的（脚本、数据、样式）不接。 */
export function flowShape(path: string): 'md' | 'include' | 'img' | undefined {
  const ext = pageExt(path);
  if (ext === '.md') return 'md';
  if (ext === '.html') return 'include';
  if (ext === '.svg' || PAGE_TYPES[ext]?.binary === true) return 'img';
  return undefined;
}

/** 对话流里的一项。key 在一次学习里唯一、不变（底座靠它认同一项，不重画）。 */
export type PageFlowItem =
  | {
      kind: 'learner';
      key: string;
      line: number;
      text: string;
      /** 他是选中哪几处说的（已写成给人看的一行）。 */
      quotes?: string[];
      /** 在页面 / 组件上的操作（谁发的）。 */
      op?: string;
      /** 学习对话整理过的样子（W17）。 */
      tidied?: string;
    }
  | {
      kind: 'say';
      key: string;
      line: number;
      path: string;
      /** 正本里那段话；file = true 时页面上已经另存了一份（以页面文件为准）。 */
      text: string;
      file: boolean;
    }
  | { kind: 'file'; key: string; line: number; path: string };

function quoteLine(q: MessageQuote): string {
  if (q.component !== undefined) return `组件「${q.component}」`;
  const t = (q.text ?? '').replace(/\s+/g, ' ').trim();
  const short = t.length > 60 ? `${t.slice(0, 40)}……${t.slice(-12)}` : t;
  const where = q.file !== undefined && sayLine(q.file) === undefined ? pageLabel(q.file) : '';
  return `${where !== '' && q.file !== PAGE_ENTRY ? `${where}：` : ''}『${short}』`;
}

/**
 * 从正本算对话流（按行号排）：开场时主对话照抄带来的学习者原话、学习者说的话与等回应的页面操作、学习对话直接写的话
 * （删了的不算）、接进来的内容文件（page_change 的 place / unplace；文件删了就不在）。学习者改了刚发的那句：显示改后的，
 * 改之前那半截回答不再显示（同旧对话栏）。
 */
export function pageFlow(records: NumberedRecord[]): PageFlowItem[] {
  const tidied = new Map<number, string>();
  for (const { record: r } of records) if (r.type === 'message_tidied') tidied.set(r.line, r.text);
  let out: PageFlowItem[] = [];
  /** 页面文件现在有没有（null = 删了）。 */
  const state = new Map<string, string | null>();
  const placed = new Map<string, number>();
  let opening = true;
  for (const { line, record: r } of records) {
    switch (r.type) {
      case 'thread_message':
        // 开场那条（主对话开这次学习时发来的）：只取照抄带来的学习者原话，主对话的交代不给学习者看
        if (opening) {
          for (const [i, c] of (r.cited ?? []).entries()) {
            out.push({
              kind: 'learner',
              key: `cited:${String(line)}:${String(i)}`,
              line,
              text: c.text,
            });
          }
        }
        opening = false;
        break;
      case 'user_message': {
        opening = false;
        const t = tidied.get(line);
        out.push({
          kind: 'learner',
          key: `learner:${String(line)}`,
          line,
          text: r.text,
          ...(r.quotes !== undefined && r.quotes.length > 0
            ? { quotes: r.quotes.map(quoteLine) }
            : {}),
          ...(t !== undefined ? { tidied: t } : {}),
        });
        break;
      }
      case 'component_action':
        if (r.awaited && r.state !== true) {
          out.push({
            kind: 'learner',
            key: `learner:${String(line)}`,
            line,
            text: r.text,
            op: r.component,
          });
        }
        break;
      case 'assistant_message':
        if (r.text.trim() !== '') {
          out.push({
            kind: 'say',
            key: `say:${String(line)}`,
            line,
            path: sayPath(line),
            text: r.text,
            file: false,
          });
        }
        break;
      case 'message_edited': {
        if (r.by !== 'learner') break;
        const from = r.line;
        out = out.flatMap((it): PageFlowItem[] => {
          if (it.kind === 'learner' && it.line === from) return [{ ...it, text: r.text }];
          if (it.kind === 'say' && it.line > from) return [];
          return [it];
        });
        break;
      }
      case 'page_change':
        for (const f of r.files) {
          state.set(f.path, f.hash);
          if (f.hash === null) placed.delete(f.path);
        }
        for (const p of r.place ?? []) placed.set(p, line);
        for (const p of r.unplace ?? []) placed.delete(p);
        break;
      default:
        break;
    }
  }
  out = out.flatMap((it): PageFlowItem[] => {
    if (it.kind !== 'say') return [it];
    const st = state.get(it.path);
    if (st === null) return [];
    return [st !== undefined ? { ...it, file: true } : it];
  });
  for (const [path, line] of placed) {
    if (sayLine(path) !== undefined || flowShape(path) === undefined) continue;
    if (typeof state.get(path) !== 'string') continue;
    out.push({ kind: 'file', key: `file:${path}`, line, path });
  }
  // 行号不会相同（开场照抄的几句同一行，原来的先后留着：sort 是稳定的）
  return out.sort((a, b) => a.line - b.line);
}

/** 第 line 行是学习对话直接写的话、页面上还照原样显示着（没另存、没删）：返回那段话；不是返回 undefined。 */
export function sayText(records: NumberedRecord[], path: string): string | undefined {
  const it = pageFlow(records).find((x) => x.kind === 'say' && x.path === path);
  return it?.kind === 'say' && !it.file ? it.text : undefined;
}

// ───────────── 小窗（底座）↔ 界面 ─────────────

/** 界面递给小窗的话（都带 studium: 1）。 */
export type PageFrameIn =
  /** 正本第 line 行改了这些文件：按改动局部刷新，刷新后回 applied。 */
  | { kind: 'apply'; line: number; paths: string[] }
  /** 现在该标出的改动（学习者一说话就是空的）；对比的“之前”由底座按 since 去取 at-<since>/。 */
  | { kind: 'marks'; marks: PageMark[] }
  /** 滚到用到这个文件的地方。 */
  | { kind: 'reveal'; path: string }
  | { kind: 'theme'; dark: boolean }
  /** 学习结束或在看旧的：不再递操作。 */
  | { kind: 'live'; live: boolean }
  /** 对话流现在的样子（整份）；editable = 学习者能改的那句在哪一行（停下后的最后一句）。 */
  | { kind: 'flow'; items: PageFlowItem[]; editable?: number }
  /** 学习对话正在写的那段话（还没记进正本）；running = 这一轮还在跑。 */
  | { kind: 'draft'; text: string; running: boolean };

/** 小窗递给界面的话。 */
export type PageFrameOut =
  | { kind: 'ready' }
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
  return m as unknown as PageFrameOut;
}

/** 认出界面递来的话。 */
export function pageFrameIn(data: unknown): PageFrameIn | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.studium !== 1 || typeof m.kind !== 'string') return undefined;
  return m as unknown as PageFrameIn;
}

/** 底座给页面的颜色变量（跟界面的浅色 / 深色；提示词 loop-env.md、起始工程的 style.css 用这几个名字）。 */
export const PAGE_COLORS = {
  light: { bg: '#ffffff', fg: '#141413', muted: '#73726c', border: '#e5e3da', accent: '#c96442' },
  dark: { bg: '#262624', fg: '#f5f4ed', muted: '#a6a39b', border: '#3e3d39', accent: '#d97757' },
};
