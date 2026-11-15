// 标准学习环境的底座（W23，`docs/设计/会话/学习对话.md` §11.2–§11.4；`工单/W23-可编辑的标准学习环境.md` §5）。
// 核心送 index.html 时把这个包插在最前面，先于学习对话写的任何东西执行；学习对话改不了它。它管：
// · <studium-md src>：Markdown + 公式（同界面一套：GFM、中日韩标点旁的加粗、KaTeX），资料出处画成小标签
// · <studium-include src>：插一段 HTML / SVG（里面的脚本照常执行），HTML 正文里的资料出处画成小标签
// · window.studium：send / setState（学习者在页面上的操作，组件自己写明才递）、math（KaTeX 渲染一块）
// · 报错递给界面；学习者选中的文字递给界面（收进输入框）；颜色跟界面的浅色 / 深色，换了不重载
// · 按改动局部刷新（界面递来 apply）：.md 只重画用到它的地方、样式表换掉、include 与图片只换那一处；入口、脚本、数据整页重载
// · 改动标记（界面递来 marks，W25 §4）：左边一道竖线加小字；.md 标到段，compare 时删掉的也划线（比这次回答开始前的样子）
// · 页面上的表 <studium-flow>（统一学习环境，W25 试验中）：他的话、学习对话直接写的话、放进表的内容文件按表的先后画在这里
//   （界面递来 flow；正在写的那段递来 draft，显示在 tail 那一项后面）。from 写项的名字：从它起画到下一段的起点，指不到就
//   并进前一段（src/shared/page-env.ts 的 flowSections）；一段都没有时在 <main> 末尾补一段。他在最后说话时把那句滚到顶上，
//   回答在下面接着长，不追着滚；在页面中间说话时只把那句带进视野。
// 滚动位置只交外壳在本地恢复阅读，不交给模型或写入学习正本；停留、展开折叠不采集（§11.4）。
import type { Element as HastElement, Root as HastRoot } from 'hast';
import renderMathInElement from 'katex/contrib/auto-render';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import Markdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { parseCitations } from '../shared/citation.ts';
import {
  PAGE_COLORS,
  PAGE_ENTRY,
  flowShape,
  pageExt,
  flowSections,
  pageFrameIn,
  type PageFlow,
  type PageFlowItem,
  type PageFrameOut,
  type PageMark,
} from '../shared/page-env.ts';
import { prepareMath } from '../ui/lib/math.ts';
import { blockChanges, changedLines } from '../ui/text-changes.ts';
import type { MessageImage } from '../shared/protocol-images.ts';
import { findSearchRange, highlightSearch } from './search.ts';

// ───────────── 地址 ─────────────

/** 这一版页面的根（…/now/ 或 …/at-N/）与这次学习的根（…/<钥>/，取别的版本用）。 */
const ROOT = new URL('./', location.href);
const BASE = new URL('../', ROOT);
const params = new URLSearchParams(location.search);
let live = params.get('live') === '1';

/** 页面里的一个地址 → 页面文件路径；不是这一版页面里的返回 undefined。 */
function pathOf(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url, ROOT);
  } catch {
    return undefined;
  }
  if (!u.href.startsWith(ROOT.href)) return undefined;
  try {
    return decodeURIComponent(u.pathname.slice(ROOT.pathname.length));
  } catch {
    return undefined;
  }
}

/** 取某个文件现在的样子（不走缓存）。 */
async function fetchNow(path: string): Promise<string> {
  const r = await fetch(new URL(`${encodePath(path)}?t=${String(Date.now())}`, ROOT));
  if (!r.ok) throw new Error(`加载不到 ${path}`);
  return r.text();
}

/** 取第 line 行之前那一版里的某个文件（对比用）；那时没有返回 undefined。 */
async function fetchAt(path: string, line: number): Promise<string | undefined> {
  const r = await fetch(new URL(`at-${String(line)}/${encodePath(path)}`, BASE));
  return r.ok ? r.text() : undefined;
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

// ───────────── 和界面说话 ─────────────

function post(m: PageFrameOut): void {
  window.parent.postMessage({ ...m, studium: 1 }, '*');
}

/** 正在应用一次改动时收的报错（应用完交回给工具结果）。 */
let collecting: string[] | undefined;

function reportError(message: string, file?: string): void {
  const text = message.slice(0, 2000);
  collecting?.push(file !== undefined ? `${file}：${text}` : text);
  post({ kind: 'error', message: text, ...(file !== undefined ? { file } : {}) });
}

/** 公网入口注入的访问统计，不属于教学页面；只认已知脚本，其他外部资源失败仍上报。 */
function isCloudflareBeacon(el: HTMLElement): boolean {
  if (!(el instanceof HTMLScriptElement)) return false;
  let url: URL;
  try {
    url = new URL(el.src);
  } catch {
    // 地址无效也可能是教学脚本写错，仍按原来的资源错误上报。
    return false;
  }
  return (
    url.origin === 'https://static.cloudflareinsights.com' &&
    /^\/beacon\.min\.js(?:\/v[a-f0-9]+)?$/.test(url.pathname)
  );
}

window.addEventListener(
  'error',
  (e) => {
    // 资源没加载到（图片、样式、脚本）：事件挂在元素上，不冒泡，捕获阶段才接得到
    const t = e.target;
    if (t instanceof HTMLElement && t !== document.documentElement) {
      // 先于 reportError 排除：既不送进下轮输入，也不把页面编辑误报为加载失败。
      if (isCloudflareBeacon(t)) return;
      const src = t.getAttribute('src') ?? t.getAttribute('href') ?? '';
      reportError(`加载不到 ${src}`, pathOf(src));
      return;
    }
    const at = e.lineno ? `（第 ${String(e.lineno)} 行）` : '';
    const err: unknown = e.error;
    reportError(
      `${err instanceof Error && err.stack !== undefined ? err.stack : e.message}${at}`,
      e.filename ? pathOf(e.filename) : undefined,
    );
  },
  true,
);
window.addEventListener('unhandledrejection', (e) => {
  const r: unknown = e.reason;
  reportError(`Promise 出错没接住：${r instanceof Error ? (r.stack ?? r.message) : String(r)}`);
});

const MATH = {
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '\\[', right: '\\]', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false },
  ],
  throwOnError: false,
};

declare global {
  interface Window {
    /** 页面代码调的（学习对话写的普通 JS，参数什么都可能传进来）。 */
    studium: {
      send: (text: unknown, opts?: { wait?: unknown; from?: unknown }) => void;
      setState: (text: unknown, opts?: { from?: unknown }) => void;
      math: (el?: Element) => void;
    };
  }
}

window.studium = {
  send(text, opts) {
    if (!live) return;
    post({
      kind: 'action',
      text: String(text).slice(0, 1000),
      wait: opts?.wait === true,
      ...(typeof opts?.from === 'string' ? { from: opts.from.slice(0, 40) } : {}),
    });
  },
  setState(text, opts) {
    if (!live) return;
    post({
      kind: 'state',
      text: String(text).slice(0, 1000),
      ...(typeof opts?.from === 'string' ? { from: opts.from.slice(0, 40) } : {}),
    });
  },
  math(el) {
    renderMathInElement((el ?? document.body) as HTMLElement, MATH);
  },
};

// ───────────── 颜色与底座自己的样式 ─────────────

function setTheme(dark: boolean): void {
  const c = dark ? PAGE_COLORS.dark : PAGE_COLORS.light;
  const s = document.documentElement.style;
  s.colorScheme = dark ? 'dark' : 'light';
  s.setProperty('--studium-bg', c.bg);
  s.setProperty('--studium-fg', c.fg);
  s.setProperty('--studium-muted', c.muted);
  s.setProperty('--studium-border', c.border);
  s.setProperty('--studium-accent', c.accent);
}
setTheme(params.get('theme') === 'dark');

const BASE_CSS = `
studium-md, studium-include { display: block; }
::highlight(studium-search) { background: #f6d86b; color: #241c08; }
studium-flow { display: flex; flex-direction: column; gap: 1.25rem; min-width: 0; }
studium-flow > * { min-width: 0; }
.studium-said { align-self: flex-end; max-width: 88%; display: flex; flex-direction: column; align-items: flex-end; gap: 0.3rem; scroll-margin-top: 0.75rem; }
.studium-said-box { background: color-mix(in srgb, var(--studium-fg) 7%, transparent); border-radius: 1rem; padding: 0.55rem 1rem; overflow-wrap: anywhere; }
.studium-said-text { white-space: pre-wrap; }
.studium-said-images { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-block: 0.25rem 0.5rem; }
.studium-said-image { display: flex; flex-direction: column; gap: 0.25rem; max-width: min(16rem, 100%); padding: 0; border: 0; background: transparent; color: inherit; cursor: zoom-in; font: inherit; text-align: start; }
.studium-said-image img { display: block; max-width: 100%; max-height: 12rem; object-fit: contain; border-radius: 0.5rem; }
.studium-said-image span { font-size: 0.75rem; color: var(--studium-muted); overflow-wrap: anywhere; }
.studium-image-dialog { max-width: calc(100vw - 2rem); max-height: calc(100dvh - 2rem); padding: 0.75rem; border: 1px solid var(--studium-border); border-radius: 0.75rem; color: var(--studium-fg); background: var(--studium-bg); }
.studium-image-dialog::backdrop { background: rgb(0 0 0 / 65%); }
.studium-image-dialog header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.5rem; }
.studium-image-dialog img { display: block; max-width: 100%; max-height: calc(100dvh - 7rem); object-fit: contain; }
.studium-image-dialog button { padding: 0.4rem 0.7rem; border: 1px solid var(--studium-border); border-radius: 0.5rem; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.studium-said-meta { display: block; color: var(--studium-muted); font-size: 0.78rem; }
.studium-said-quote { border-inline-start: 2px solid var(--studium-border); padding-inline-start: 0.5em; margin-bottom: 0.2rem; }
.studium-said-tool { color: var(--studium-muted); font: inherit; font-size: 0.78rem; background: none; border: 0; padding: 0; cursor: pointer; }
.studium-said-tool:hover { color: var(--studium-fg); }
.studium-said-tool[disabled] { opacity: 0.5; cursor: default; }
.studium-said-tidied { align-self: stretch; color: var(--studium-muted); font-size: 0.9rem; border-inline-start: 2px solid var(--studium-border); padding-inline-start: 0.75em; white-space: pre-wrap; }
.studium-said-edit { display: flex; flex-direction: column; align-items: flex-end; gap: 0.4rem; width: min(36rem, 100%); align-self: flex-end; }
.studium-said-edit textarea { width: 100%; box-sizing: border-box; font: inherit; color: inherit; background: transparent; border: 1px solid var(--studium-border); border-radius: 0.75rem; padding: 0.5rem 0.75rem; }
.studium-said-edit div { display: flex; gap: 0.75rem; }
.studium-draft-wait { color: var(--studium-muted); letter-spacing: 0.2em; animation: studium-pulse 1.2s ease-in-out infinite; }
@keyframes studium-pulse { 50% { opacity: 0.3; } }
.studium-flow-tail { display: block; }
.studium-jump {
  position: fixed; inset-inline-end: 1rem; bottom: 1rem; z-index: 10; cursor: pointer;
  font: 600 12px/2 system-ui, sans-serif; padding: 0 12px; border: 0; border-radius: 999px;
  background: var(--studium-accent); color: #fff; box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
}
.studium-changed, .studium-changed-all { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; scroll-margin: 3rem; }
.studium-gone { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; color: var(--studium-muted); font-size: 0.85em; scroll-margin: 3rem; }
tr.studium-ins { border-inline-start: 0; }
tr.studium-ins > :first-child { box-shadow: inset 3px 0 0 var(--studium-accent); }
.studium-changed, .studium-changed-text { position: relative; }
.studium-changed[data-studium-mark]::before, .studium-changed-text[data-studium-mark]::before {
  content: attr(data-studium-mark); position: absolute; top: -1.3em; inset-inline-start: 0; z-index: 1;
  font: 600 11px/1.6 system-ui, sans-serif; color: var(--studium-accent); pointer-events: none;
}
.studium-flash { animation: studium-flash 1.6s ease-out 1; }
@keyframes studium-flash { from { background-color: color-mix(in srgb, var(--studium-accent) 22%, transparent); } to { background-color: transparent; } }
.studium-del { color: var(--studium-muted); text-decoration: line-through; }
.studium-ins { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; scroll-margin: 3rem; }
.studium-del-fold > summary { cursor: pointer; color: var(--studium-muted); font-size: 0.9em; }
.studium-missing { color: var(--studium-muted); font-size: 0.9em; }
.studium-cite {
  display: inline-block; margin: 0 0.15em; padding: 0 0.45em; border: 1px solid var(--studium-border);
  border-radius: 6px; font: 0.75em/1.6 system-ui, sans-serif; color: var(--studium-accent);
  background: transparent; cursor: pointer; vertical-align: 0.1em; max-width: 16rem;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
`;

function injectBaseCss(): void {
  const style = document.createElement('style');
  style.dataset.studium = 'base';
  style.textContent = BASE_CSS;
  document.head.prepend(style);
}

// ───────────── <studium-md> ─────────────

const REMARK = [remarkGfm, remarkCjkFriendly, remarkMath];

/** 资料出处标记 → 小标签链接（#studium-cite-N），点了请界面打开那段原文。 */
function linkCites(text: string): { text: string; cites: ReturnType<typeof parseCitations> } {
  const cites = parseCitations(text);
  let out = '';
  let last = 0;
  cites.forEach((c, i) => {
    out += `${text.slice(last, c.start)}[${c.file}](#studium-cite-${String(i)})`;
    last = c.end;
  });
  return { text: out + text.slice(last), cites };
}

/** Markdown 交给解析器之前的样子（出处标记换成链接、公式写法归一）；行号按这份算。 */
function prepareMd(raw: string): { text: string; cites: ReturnType<typeof parseCitations> } {
  const { text, cites } = linkCites(raw);
  return { text: prepareMath(text, false), cites };
}

/**
 * 把改过的行所在的块标出来（studium-ins）。整份照常解析、只加记号，不把文字切开分别解析：表格、代码块、多行公式都保持完整。
 * 表格标到行、列表标到项，别的标整块（外面包一层：公式块之后会被 KaTeX 整个换掉，记号加在它身上留不住）。排在 KaTeX 之前跑。
 */
function rehypeMarkLines(changed: ReadonlySet<number>) {
  const hit = (n: {
    position?: { start: { line: number }; end: { line: number } } | undefined;
  }) => {
    const p = n.position;
    if (p === undefined) return false;
    for (let l = p.start.line; l <= p.end.line; l++) if (changed.has(l)) return true;
    return false;
  };
  const tag = (el: HastElement) => {
    const c = el.properties.className;
    el.properties.className = [...(Array.isArray(c) ? c : []), 'studium-ins'];
  };
  const find = (el: HastElement, name: string, depth: number): HastElement[] =>
    el.children.flatMap((k) =>
      k.type !== 'element'
        ? []
        : k.tagName === name
          ? [k]
          : depth > 0
            ? find(k, name, depth - 1)
            : [],
    );
  return (tree: HastRoot) => {
    tree.children = tree.children.map((node) => {
      if (node.type !== 'element' || !hit(node)) return node;
      const parts =
        node.tagName === 'table'
          ? find(node, 'tr', 1)
          : node.tagName === 'ul' || node.tagName === 'ol'
            ? find(node, 'li', 0)
            : [];
      const hits = parts.filter(hit);
      if (hits.length > 0) {
        hits.forEach(tag);
        return node;
      }
      return {
        type: 'element',
        tagName: 'div',
        properties: { className: ['studium-ins'] },
        children: [node],
      } satisfies HastElement;
    });
  };
}

/** changedFrom：改之前的全文；给了就把新的、改过的块标出来（不显示删掉的）。 */
function Md(props: { text: string; changedFrom?: string }) {
  const { text, cites } = prepareMd(props.text);
  const changed =
    props.changedFrom !== undefined
      ? changedLines(prepareMd(props.changedFrom).text, text)
      : undefined;
  const components: Components = {
    a: ({ href, children, ...rest }) => {
      const m = /^#studium-cite-(\d+)$/.exec(href ?? '');
      const c = m !== null ? cites[Number(m[1])] : undefined;
      if (c === undefined)
        return (
          <a href={href} {...rest}>
            {children}
          </a>
        );
      return (
        <button
          type="button"
          className="studium-cite"
          title={`${c.material} · ${c.file} L${String(c.from)}${c.to !== c.from ? `–${String(c.to)}` : ''}`}
          onClick={() =>
            post({ kind: 'cite', material: c.material, file: c.file, from: c.from, to: c.to })
          }
        >
          {c.material} · {c.file}
        </button>
      );
    },
  };
  return (
    <Markdown
      remarkPlugins={REMARK}
      rehypePlugins={
        changed !== undefined && changed.size > 0
          ? [[rehypeMarkLines, changed], rehypeKatex]
          : [rehypeKatex]
      }
      components={components}
    >
      {text}
    </Markdown>
  );
}

const LONG_DEL_CHARS = 200;
const LONG_DEL_LINES = 4;

function Removed(props: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = props.text.length > LONG_DEL_CHARS || props.text.split('\n').length > LONG_DEL_LINES;
  const struck = (
    <div className="studium-del">
      <Md text={props.text} />
    </div>
  );
  if (!long) return struck;
  return (
    <details
      className="studium-del-fold"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>划掉了一大段（{props.text.replace(/\s+/g, '').length} 字），点开看</summary>
      {struck}
    </details>
  );
}

/**
 * 这次回答开始前 → 现在。不显示删掉的（默认）：整份照常画，只把新的、改过的块标出来。连删掉的也显示（compare）：
 * 按 Markdown 的块分段，删掉的块划线、新的块标出；每一段都是完整的块，各自解析不会拆坏表格、代码、公式。
 */
function Diff(props: { before: string; after: string; showDeleted: boolean }) {
  if (!props.showDeleted) return <Md text={props.after} changedFrom={props.before} />;
  const parts: ReactNode[] = blockChanges(props.before, props.after).map((c, i) =>
    c.kind === 'same' ? (
      <Md key={i} text={c.text} />
    ) : c.kind === 'del' ? (
      <Removed key={i} text={c.text} />
    ) : (
      <div key={i} className="studium-ins">
        <Md text={c.text} />
      </div>
    ),
  );
  return <>{parts}</>;
}

class StudiumMd extends HTMLElement {
  private mdRoot: Root | undefined;
  private mdText: string | undefined;
  private mdFailed: string | undefined;
  private mdBefore: string | undefined;
  private mdShowDeleted = false;
  /** 已经为哪个文件取过内容（挪动位置会重新接上页面，不为此重取）。 */
  private mdLoaded: string | undefined;

  static get observedAttributes(): string[] {
    return ['src'];
  }

  get path(): string | undefined {
    const src = this.getAttribute('src');
    return src === null ? undefined : pathOf(src);
  }

  connectedCallback(): void {
    this.dataset.studiumSrc = this.path ?? '';
    if (this.mdLoaded !== undefined && this.mdLoaded === this.path) return;
    void this.load();
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this.dataset.studiumSrc = this.path ?? '';
    void this.load();
  }

  /** 重新取文件内容再画（改动应用时调）。 */
  load(): Promise<void> {
    const path = this.path;
    this.mdLoaded = path;
    const run = async () => {
      if (path === undefined) {
        this.mdFailed = 'src 要写这一页里的文件，如 内容/受力.md';
      } else {
        try {
          this.mdText = await fetchNow(path);
          this.mdFailed = undefined;
        } catch (e) {
          this.mdFailed = e instanceof Error ? e.message : String(e);
          reportError(this.mdFailed, path);
        }
      }
      this.render();
    };
    return run();
  }

  /** 设对比的“之前”（undefined = 不对比）；showDeleted = 删掉的也划线显示。 */
  setBefore(before: string | undefined, showDeleted: boolean): void {
    if (this.mdBefore === before && this.mdShowDeleted === showDeleted) return;
    this.mdBefore = before;
    this.mdShowDeleted = showDeleted;
    this.render();
  }

  private render(): void {
    this.mdRoot ??= createRoot(this);
    if (this.mdFailed !== undefined) {
      this.mdRoot.render(<p className="studium-missing">（{this.mdFailed}）</p>);
      return;
    }
    if (this.mdText === undefined) return;
    // 只删了东西、又不显示删掉的：没有哪一块可标，整块标出来（改动不能看不出）
    this.classList.toggle(
      'studium-changed-all',
      this.mdBefore !== undefined &&
        !this.mdShowDeleted &&
        this.mdBefore !== this.mdText &&
        changedLines(prepareMd(this.mdBefore).text, prepareMd(this.mdText).text).size === 0,
    );
    this.mdRoot.render(
      this.mdBefore !== undefined ? (
        <Diff before={this.mdBefore} after={this.mdText} showDeleted={this.mdShowDeleted} />
      ) : (
        <Md text={this.mdText} />
      ),
    );
  }
}

// ───────────── <studium-include> ─────────────

/** HTML 正文用和 Markdown 相同的出处格式；只改文字节点，不改代码、公式或其他组件的内容。 */
function renderHtmlCites(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      const excluded = parent?.closest(
        'script, style, textarea, pre, code, a, button, svg, math, .katex, studium-md, studium-flow',
      );
      return parent === null || (excluded != null && root.contains(excluded))
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    nodes.push(node as Text);
  }
  for (const node of nodes) {
    const raw = node.data;
    const cites = parseCitations(raw);
    if (cites.length === 0) continue;
    const content = document.createDocumentFragment();
    let last = 0;
    for (const c of cites) {
      content.append(raw.slice(last, c.start));
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'studium-cite';
      button.textContent = `${c.material} · ${c.file}`;
      button.title = `${c.material} · ${c.file} L${String(c.from)}${c.to !== c.from ? `–${String(c.to)}` : ''}`;
      button.addEventListener('click', () => {
        post({ kind: 'cite', material: c.material, file: c.file, from: c.from, to: c.to });
      });
      content.append(button);
      last = c.end;
    }
    content.append(raw.slice(last));
    node.replaceWith(content);
  }
}

class StudiumInclude extends HTMLElement {
  /** 已经为哪个文件放过内容：只挪位置（重新接上页面）不重放，里面交互的状态留着。 */
  private incLoaded: string | undefined;

  static get observedAttributes(): string[] {
    return ['src'];
  }

  get path(): string | undefined {
    const src = this.getAttribute('src');
    return src === null ? undefined : pathOf(src);
  }

  connectedCallback(): void {
    this.dataset.studiumSrc = this.path ?? '';
    if (this.incLoaded !== undefined && this.incLoaded === this.path) return;
    void this.load();
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this.dataset.studiumSrc = this.path ?? '';
    void this.load();
  }

  async load(): Promise<void> {
    const path = this.path;
    this.incLoaded = path;
    if (path === undefined) {
      this.innerHTML = '<p class="studium-missing">（src 要写这一页里的文件）</p>';
      return;
    }
    let text: string;
    try {
      text = await fetchNow(path);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      reportError(msg, path);
      this.textContent = `（${msg}）`;
      return;
    }
    this.innerHTML = text;
    // innerHTML 放进来的脚本不执行：照原样换一份新的
    for (const old of [...this.querySelectorAll('script')]) {
      const s = document.createElement('script');
      for (const a of old.attributes) s.setAttribute(a.name, a.value);
      s.textContent = old.textContent;
      old.replaceWith(s);
    }
    window.studium.math(this);
    renderHtmlCites(this);
  }
}

customElements.define('studium-md', StudiumMd);
customElements.define('studium-include', StudiumInclude);

// ───────────── 页面上的表 <studium-flow> ─────────────

let flowItems: PageFlowItem[] = [];
/** 这一轮从页面上拿掉的项：原处留一行“这里拿掉了…”（他下次说话就没了）。 */
let flowGone: NonNullable<PageFlow['gone']> = [];
/** 这一轮接下来的输出接在哪一项后面（正在写的那段话显示在这里）。 */
let flowTail: string | undefined;
/** 学习者能改的那句在哪一行（停下后的最后一句）。 */
let flowEditable: number | undefined;
/** 界面递来过表没有（没递来之前不画，也不补那一段）。 */
let flowGot = false;
let draft = { text: '', running: false };
/** 每一项元素上挂的 React 根、上次画的内容（一样就不重画）。 */
const flowRoots = new WeakMap<Element, Root>();
const flowDrawn = new WeakMap<Element, string>();

class StudiumFlow extends HTMLElement {
  static get observedAttributes(): string[] {
    return ['from'];
  }

  connectedCallback(): void {
    if (flowGot) renderFlows();
  }

  disconnectedCallback(): void {
    if (flowGot) queueMicrotask(renderFlows);
  }

  attributeChangedCallback(): void {
    if (this.isConnected && flowGot) renderFlows();
  }

  /** 从哪一项起画（项的名字）；null = 从头。 */
  get from(): string | null {
    const raw = this.getAttribute('from');
    return raw === null || raw.trim() === '' ? null : raw.trim();
  }
}

customElements.define('studium-flow', StudiumFlow);

/** 页面上的各段，按在文档里的先后；一段都没有时在 <main> 末尾补一段（W23 的旧页面、模型删光了）。 */
function flowHosts(): StudiumFlow[] {
  const all = () =>
    [...document.querySelectorAll('studium-flow')].filter(
      (e): e is StudiumFlow => e instanceof StudiumFlow,
    );
  if (all().length === 0) {
    const el = document.createElement('studium-flow');
    el.dataset.studium = 'flow';
    (document.querySelector('main') ?? document.body).append(el);
  }
  return all();
}

const draftEl = document.createElement('div');
draftEl.className = 'studium-draft';
draftEl.dataset.flowKey = '~draft';
/** 垫底的空白（接在 body 最后）。 */
const tailEl = document.createElement('div');
tailEl.className = 'studium-flow-tail';
tailEl.dataset.studium = 'tail';
tailEl.setAttribute('aria-hidden', 'true');

/** 画在表里的一样东西：表里的一项，或这一轮拿掉的项留在原处的一行记号。 */
type Shown = { name: string; item: PageFlowItem } | { name: string; gone: string };

function flowNodeKey(x: Shown): string {
  if (!('item' in x)) return x.name;
  const it = x.item;
  return it.kind === 'say' ? `${it.name}:${it.file ? 'file' : 'text'}` : it.name;
}

/** 表里各项，加上拿掉的项在原处的记号（接在它原来前面那一项后面；前面没有了就在最前）。 */
function shownList(): Shown[] {
  const out: Shown[] = flowItems.map((it) => ({ name: it.name, item: it }));
  for (const g of flowGone) {
    const at = g.after === undefined ? -1 : out.findIndex((x) => x.name === g.after);
    out.splice(at + 1, 0, { name: `~gone:${g.name}`, gone: g.what });
  }
  return out;
}

/** 页面上某一项现在的元素。 */
function flowNode(name: string): HTMLElement | undefined {
  for (const el of document.querySelectorAll<HTMLElement>('studium-flow > [data-flow-name]')) {
    if (el.dataset.flowName === name) return el;
  }
  return undefined;
}

function makeFlowNode(x: Shown): HTMLElement {
  let el: HTMLElement;
  if (!('item' in x)) {
    el = document.createElement('div');
    el.className = 'studium-gone';
    el.textContent = `这里拿掉了：${x.gone}`;
    el.dataset.flowKey = flowNodeKey(x);
    el.dataset.flowName = x.name;
    return el;
  }
  const it = x.item;
  if (it.kind === 'learner') {
    el = document.createElement('div');
    el.className = 'studium-said';
  } else if (it.kind === 'say' && !it.file) {
    el = document.createElement('div');
    el.className = 'studium-say';
    el.dataset.studiumSrc = it.path;
  } else {
    const shape = it.kind === 'say' ? 'md' : flowShape(it.path);
    el = document.createElement(
      shape === 'include' ? 'studium-include' : shape === 'img' ? 'img' : 'studium-md',
    );
    el.setAttribute('src', encodePath(it.path));
    if (shape === 'img') el.setAttribute('alt', '');
    if (it.kind === 'say') el.classList.add('studium-say');
  }
  el.dataset.flowKey = flowNodeKey(x);
  el.dataset.flowName = it.name;
  return el;
}

function drawFlowNode(el: HTMLElement, x: Shown): void {
  if (!('item' in x)) return;
  const it = x.item;
  if (it.kind === 'file' || (it.kind === 'say' && it.file)) return;
  const editable = it.kind === 'learner' && flowEditable === it.line && it.op === undefined;
  const sig =
    it.kind === 'learner'
      ? JSON.stringify([it.text, it.quotes, it.images, it.op, it.tidied, editable])
      : it.text;
  if (flowDrawn.get(el) === sig) return;
  flowDrawn.set(el, sig);
  let root = flowRoots.get(el);
  if (root === undefined) {
    root = createRoot(el);
    flowRoots.set(el, root);
  }
  root.render(
    it.kind === 'learner' ? <Said item={it} editable={editable} /> : <Md text={it.text} />,
  );
}

function dropFlowNode(el: Element): void {
  flowRoots.get(el)?.unmount();
  flowRoots.delete(el);
  el.remove();
}

/**
 * 把一段画成 want 这几样（draftAfter 有值时，正在写的话接在那一项后面；空字符串 = 这一段最后）：已有的不动、不重画，
 * 只插新的、挪动过的。别的段里画过的同一项挪过来，不重建（里面交互的状态留着）；所以这里不清理多出来的，
 * 等各段都画完再统一去掉哪一段都不要的（renderFlows）。
 */
function syncFlow(
  flow: StudiumFlow,
  want: Shown[],
  draftAfter: string | undefined,
  existing: Map<string, HTMLElement>,
): void {
  if (draftEl.parentElement === flow && draftAfter === undefined) draftEl.remove();
  const nodes: HTMLElement[] = [];
  for (const x of want) {
    const key = flowNodeKey(x);
    const had = existing.get(key);
    const el = had?.isConnected === true ? had : makeFlowNode(x);
    drawFlowNode(el, x);
    nodes.push(el);
    if (draftAfter === x.name && draft.running) nodes.push(draftEl);
  }
  if (draftAfter === '' && draft.running) nodes.push(draftEl);
  if (!draft.running) draftEl.remove();
  const managed = (el: Element | null): Element | null => {
    let cur = el;
    while (cur !== null && (!(cur instanceof HTMLElement) || cur.dataset.flowKey === undefined)) {
      cur = cur.nextElementSibling;
    }
    return cur;
  };
  let ref = managed(flow.firstElementChild);
  for (const n of nodes) {
    if (n === ref) ref = managed(ref.nextElementSibling);
    else flow.insertBefore(n, ref);
  }
}

let seenSaid: Set<string> | undefined;
let renderingFlows = false;

function renderFlows(): void {
  // 补那一段时它一接上页面又会叫到这里：外面这次接着画就行
  if (!flowGot || document.readyState === 'loading' || renderingFlows) return;
  renderingFlows = true;
  try {
    const hosts = flowHosts();
    const shown = shownList();
    const sections = flowSections(
      hosts.map((h) => h.from),
      shown.map((x) => x.name),
    );
    const byName = new Map(shown.map((x) => [x.name, x]));
    // 已经画着的各项（别的段里画过的挪过来，不重建）
    const existing = new Map<string, HTMLElement>();
    for (const el of document.querySelectorAll<HTMLElement>('studium-flow > [data-flow-key]')) {
      if (el.dataset.flowKey !== undefined) existing.set(el.dataset.flowKey, el);
    }
    // 正在写的话：接在 tail 那一项后面；没有 tail（表还是空的）就接在最后一段末尾
    const tailOwner =
      flowTail !== undefined ? sections.findIndex((s) => s.includes(flowTail ?? '')) : -1;
    hosts.forEach((h, k) => {
      const want = (sections[k] ?? []).flatMap((n) => {
        const it = byName.get(n);
        return it !== undefined ? [it] : [];
      });
      const draftAfter =
        tailOwner === k ? flowTail : tailOwner < 0 && k === hosts.length - 1 ? '' : undefined;
      syncFlow(h, want, draftAfter, existing);
    });
    // 各段都画完了：哪一段都不要的去掉
    const keep = new Set(shown.map(flowNodeKey));
    for (const el of document.querySelectorAll<HTMLElement>('studium-flow > [data-flow-key]')) {
      if (el !== draftEl && !keep.has(el.dataset.flowKey ?? '')) dropFlowNode(el);
    }
    if (tailEl.parentElement !== document.body || document.body.lastElementChild !== tailEl) {
      document.body.append(tailEl);
    }
  } finally {
    renderingFlows = false;
  }
  renderDraft();
  fitTail();
  // 他刚说的那句：说在最后就滚到顶上，回答在下面接着长（不追着滚）；说在页面中间就只把那句带进视野。
  // 第一次画（打开页面）不算刚说的
  const said = flowItems.flatMap((it) => (it.kind === 'learner' ? [it.name] : []));
  if (seenSaid === undefined) {
    seenSaid = new Set(said);
    settleScroll();
  } else {
    const fresh = said.filter((k) => !seenSaid?.has(k)).at(-1);
    for (const k of said) seenSaid.add(k);
    if (fresh !== undefined) {
      userMoved = false;
      const el = flowNode(fresh);
      const atEnd = flowItems.at(-1)?.name === fresh;
      el?.scrollIntoView({ block: atEnd ? 'start' : 'nearest', behavior: 'smooth' });
    }
  }
  updateJump();
}

function renderDraft(): void {
  if (!draftEl.isConnected) return;
  let root = flowRoots.get(draftEl);
  if (root === undefined) {
    root = createRoot(draftEl);
    flowRoots.set(draftEl, root);
  }
  root.render(
    draft.text.trim() !== '' ? (
      <Md text={draft.text} />
    ) : (
      <span className="studium-draft-wait">···</span>
    ),
  );
}

let draftQueued = false;
function setDraft(text: string, running: boolean): void {
  const was = draft.running;
  draft = { text, running };
  if (was !== running) {
    renderFlows();
    return;
  }
  if (draftQueued) return;
  draftQueued = true;
  requestAnimationFrame(() => {
    draftQueued = false;
    renderDraft();
  });
}

/** 他最近说的那句（按说话的先后，不按在页面上的位置）。 */
function lastSaid(): Element | undefined {
  let last: Extract<PageFlowItem, { kind: 'learner' }> | undefined;
  for (const it of flowItems)
    if (it.kind === 'learner' && (last === undefined || it.line >= last.line)) last = it;
  return last !== undefined ? flowNode(last.name) : undefined;
}

/**
 * 垫底的空白：让他最后说的那句能滚到屏幕顶上（回答还短时页面不够长）。回答长出来，空白就缩回去；他在页面中间说的，
 * 下面本来就有内容，不用垫。只按元素位置算，不看整页高度（内容不满一屏时整页高度就是屏幕高度，算不准）。
 */
function fitTail(): void {
  if (!tailEl.isConnected) return;
  const said = lastSaid();
  const cur = tailEl.offsetHeight;
  let need = 0;
  if (said !== undefined) {
    const used = tailEl.getBoundingClientRect().top - said.getBoundingClientRect().top;
    need = Math.max(0, Math.floor(window.innerHeight - 16 - used));
  }
  if (Math.abs(need - cur) > 1) tailEl.style.height = `${String(need)}px`;
}

/** 打开页面时滚到哪：整页重载的回原处；别的滚到他最后说的那句。内容是陆续加载的，隔一会儿再对几次，他自己动过就不再管。 */
let pendingScroll: { y: number } | 'last' | undefined = 'last';
let userMoved = false;
let restoringScroll = false;
let scrollObserved = false;
let scrollTimer: ReturnType<typeof setTimeout> | undefined;
const reportScroll = () => {
  if (!scrollObserved || pendingScroll !== undefined || (restoringScroll && !userMoved)) return;
  post({ kind: 'scroll', y: Math.max(0, window.scrollY) });
};
window.addEventListener(
  'scroll',
  () => {
    if (pendingScroll !== undefined || (restoringScroll && !userMoved)) return;
    scrollObserved = true;
    if (scrollTimer !== undefined) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined;
      reportScroll();
    }, 250);
  },
  { passive: true },
);
window.addEventListener('pagehide', () => {
  clearTimeout(scrollTimer);
  reportScroll();
});
for (const ev of ['wheel', 'touchmove', 'keydown', 'mousedown']) {
  window.addEventListener(
    ev,
    () => {
      userMoved = true;
    },
    { passive: true, capture: true },
  );
}

function settleScroll(): void {
  const target = pendingScroll;
  pendingScroll = undefined;
  if (target === undefined) return;
  restoringScroll = target !== 'last';
  const go = () => {
    if (userMoved) return;
    fitTail();
    if (target === 'last') lastSaid()?.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, target.y);
  };
  go();
  for (const ms of [300, 1000]) setTimeout(go, ms);
  setTimeout(() => {
    go();
    restoringScroll = false;
  }, 2500);
}

function SaidImage({ image }: { image: MessageImage }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const src = new URL(`images/${encodeURIComponent(image.id)}`, BASE).href;
  return (
    <>
      <button
        type="button"
        className="studium-said-image"
        onClick={() => dialog.current?.showModal()}
        aria-label={`查看原图：${image.name}`}
      >
        {failed ? (
          <span>图片暂时无法读取</span>
        ) : (
          <img
            src={src}
            alt={image.name}
            width={image.width}
            height={image.height}
            loading="lazy"
            onError={() => setFailed(true)}
          />
        )}
        <span>{image.name}</span>
      </button>
      <dialog ref={dialog} className="studium-image-dialog" aria-label={image.name}>
        <header>
          <span>{image.name}</span>
          <button type="button" onClick={() => dialog.current?.close()}>
            关闭
          </button>
        </header>
        <img src={src} alt={image.name} width={image.width} height={image.height} />
      </dialog>
    </>
  );
}

/** 学习者的一句话（原话照样显示，不按 Markdown 画；公式照常渲染）。 */
function Said(props: { item: Extract<PageFlowItem, { kind: 'learner' }>; editable: boolean }) {
  const { item, editable } = props;
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [tidied, setTidied] = useState(false);
  if (editing !== undefined) {
    return (
      <div className="studium-said-edit">
        <textarea
          value={editing}
          rows={Math.min(8, Math.max(2, editing.split('\n').length))}
          onChange={(e) => setEditing(e.target.value)}
        />
        <div>
          <button type="button" className="studium-said-tool" onClick={() => setEditing(undefined)}>
            取消
          </button>
          <button
            type="button"
            className="studium-said-tool"
            disabled={editing.trim() === ''}
            onClick={() => {
              post({ kind: 'edit-last', text: editing });
              setEditing(undefined);
            }}
          >
            改好了，重新回答
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="studium-said-box">
        {item.op !== undefined && <span className="studium-said-meta">在「{item.op}」上</span>}
        {(item.quotes ?? []).map((q, i) => (
          <span key={i} className="studium-said-meta studium-said-quote">
            {q}
          </span>
        ))}
        {item.images !== undefined && item.images.length > 0 && (
          <div className="studium-said-images">
            {item.images.map((image) => (
              <SaidImage key={image.id} image={image} />
            ))}
          </div>
        )}
        <MathText key={item.text} className="studium-said-text" text={item.text} />
      </div>
      {item.tidied !== undefined && (
        <button type="button" className="studium-said-tool" onClick={() => setTidied((o) => !o)}>
          {tidied ? '收起整理后的' : '看整理后的'}
        </button>
      )}
      {item.tidied !== undefined && tidied && (
        <MathText key={item.tidied} className="studium-said-tidied" text={item.tidied} />
      )}
      {editable && (
        <button type="button" className="studium-said-tool" onClick={() => setEditing(item.text)}>
          改这句
        </button>
      )}
    </>
  );
}

/** 一段原样的文字，里面的公式渲染出来（文字变了整个换掉重画：KaTeX 改过的节点不交回给 React 对）。 */
function MathText(props: { text: string; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current !== null) window.studium.math(box.current);
  }, []);
  return (
    <div ref={box} className={props.className}>
      {props.text}
    </div>
  );
}

// ───────────── 用到某个文件的地方 ─────────────

/** 页面上用到这个文件的元素（studium-md / include、样式表、图片、脚本、小窗……）。 */
function usersOf(path: string): Element[] {
  const out: Element[] = [];
  for (const el of document.querySelectorAll('[src], link[href]')) {
    const ref = el.getAttribute('src') ?? el.getAttribute('href');
    if (ref !== null && pathOf(ref) === path) out.push(el);
  }
  return out;
}

/** 这些元素能不能只刷新它们自己（不能的整页重载）。 */
function refreshable(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'studium-md' || tag === 'studium-include') return true;
  if (tag === 'link') return (el.getAttribute('rel') ?? '').includes('stylesheet');
  return ['img', 'source', 'video', 'audio', 'object'].includes(tag);
}

function bump(el: Element, attr: string, line: number): void {
  const ref = el.getAttribute(attr);
  if (ref === null) return;
  el.setAttribute(
    attr,
    `${ref.replace(/[?&]v=\d+$/, '')}${ref.includes('?') ? '&' : '?'}v=${String(line)}`,
  );
}

/** 显示得出来的元素（标记、滚过去用）；样式表、脚本没有位置。 */
function visible(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag !== 'link' && tag !== 'script' && tag !== 'source';
}

// ───────────── 应用改动 ─────────────

const SETTLE_MS = 600;
/** 整页重载前记下的：哪一次改动、滚到哪（window.name 跨重载还在）。 */
const RELOAD_KEY = 'studium-reload:';

async function apply(line: number, paths: string[]): Promise<void> {
  const errors: string[] = [];
  collecting = errors;
  const work: Promise<void>[] = [];
  let reload = false;
  for (const path of paths) {
    const users = usersOf(path);
    const ext = pageExt(path);
    if (path === PAGE_ENTRY) reload = true;
    else if (users.length === 0) {
      // 没有元素直接用它：脚本里 import 的模块、fetch 的数据要整页重载才换得上；别的（没被引用的文字、图）看不到，不用动
      if (ext === '.js' || ext === '.mjs' || ext === '.json' || ext === '.csv' || ext === '.txt') {
        reload = true;
      }
    } else if (!users.every(refreshable)) reload = true;
    else {
      for (const el of users) {
        if (el instanceof StudiumMd || el instanceof StudiumInclude) work.push(el.load());
        else if (el.tagName.toLowerCase() === 'link') bump(el, 'href', line);
        else bump(el, 'src', line);
        if (visible(el)) flash(el);
      }
    }
  }
  if (reload) {
    window.name = `${RELOAD_KEY}${JSON.stringify({ line, y: window.scrollY })}`;
    location.reload();
    return;
  }
  await Promise.all(work);
  await sleep(SETTLE_MS);
  collecting = undefined;
  post({ kind: 'applied', line, errors });
}

function flash(el: Element): void {
  el.classList.remove('studium-flash');
  // 强制重排，让同一个元素再闪一次
  el.getBoundingClientRect();
  el.classList.add('studium-flash');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ───────────── 改动标记（W25 §4）─────────────
// 标哪些由界面算好递来（pageMarks：这一轮被改、挪过的已有内容和放到别处的新内容；接在他那句话后面的回应本身不在里面），
// 这里不按元素位置判断。样子：左边一道强调色的竖线加一个小字（改过 / 挪过 / 新）。.md 标到段：只把新的、改过的段标出来，
// compare 时才连删掉的也划线显示。图、交互标整块，改动刚到时闪一下。标出的不在屏幕里，角上给“别处改了 N 处”。

let marked: Element[] = [];
let comparing: StudiumMd[] = [];
/** 已经闪过的改动到哪一行（打开页面时已有的标记不闪）。 */
let flashedUpTo: number | undefined;

/** 一处改动在页面上的元素：表里的一项，或用到这个文件的地方。 */
function markTargets(path: string): Element[] {
  const node = flowNode(path);
  if (node !== undefined) return [node];
  // 不是表里的项：用到这个文件的地方，表外面的和表里某一项里面引用的都算；这一轮回应那一串里面的不标
  return usersOf(path).filter((el) => {
    if (!visible(el)) return false;
    const host = el.closest<HTMLElement>('studium-flow > [data-flow-name]');
    if (host === null) return true;
    return flowItems.find((x) => x.name === host.dataset.flowName)?.reply !== true;
  });
}

async function setMarks(marks: PageMark[]): Promise<void> {
  for (const el of marked) {
    el.classList.remove('studium-changed', 'studium-changed-text');
    el.removeAttribute('data-studium-mark');
  }
  marked = [];
  const fresh = flashedUpTo;
  flashedUpTo = Math.max(flashedUpTo ?? 0, ...marks.map((m) => m.line));
  const stillComparing = new Set<StudiumMd>();
  for (const m of marks) {
    if (m.deleted) continue;
    if (m.path === PAGE_ENTRY) {
      if (m.existed) await markEntryChanges(m.since);
      continue;
    }
    const label = !m.existed ? '新' : m.moved === true ? '挪过' : '改过';
    for (const el of markTargets(m.path)) {
      // 文字改过：标到段（比这一轮开始前的样子）
      if (el instanceof StudiumMd && m.existed && m.moved !== true) {
        const before = m.before ?? (await fetchAt(m.path, m.since));
        if (before !== undefined) {
          stillComparing.add(el);
          el.setBefore(before, m.compare);
          mark(el, label, 'studium-changed-text');
          continue;
        }
      }
      mark(el, label, 'studium-changed');
      if (fresh !== undefined && m.line > fresh) flash(el);
    }
  }
  for (const el of comparing) if (!stillComparing.has(el)) el.setBefore(undefined, false);
  comparing = [...stillComparing];
  updateJump();
}

/** 标出来的改动不在屏幕里时，角上给一个跳过去的入口（改动必须找得到，§11.3）；都在屏幕里、或没有改动时不出现。 */
let jumpEl: HTMLButtonElement | undefined;

/** 把这个元素藏起来的那些收着的 <details>（由里到外）；它在 summary 里不算藏着。 */
function foldedIn(el: Element): HTMLDetailsElement[] {
  const out: HTMLDetailsElement[] = [];
  for (
    let d = el.parentElement?.closest('details') ?? null;
    d !== null;
    d = d.parentElement?.closest('details') ?? null
  ) {
    if (d.open) continue;
    const sum = d.querySelector(':scope > summary');
    if (sum === null || !sum.contains(el)) out.push(d);
  }
  return out;
}

/** 看不到：在屏幕外面，或在收着的折叠里面。 */
function offscreen(el: Element): boolean {
  if (foldedIn(el).length > 0) return true;
  const r = el.getBoundingClientRect();
  return r.bottom < 0 || r.top > window.innerHeight;
}

/** 一处标记跳过去时落在哪：.md 落在第一段改过的地方。 */
function markSpot(el: Element): Element {
  return el.querySelector('.studium-ins') ?? el;
}

/** 现在标着的地方：改过、挪过、新放的，加上这一轮拿掉的项留在原处的记号。 */
function markSpots(): Element[] {
  return [...marked, ...document.querySelectorAll('studium-flow > .studium-gone')]
    .filter((el) => el.isConnected)
    .map(markSpot);
}

function updateJump(): void {
  const out = markSpots().filter(offscreen);
  if (out.length === 0) {
    jumpEl?.remove();
    return;
  }
  if (jumpEl === undefined) {
    jumpEl = document.createElement('button');
    jumpEl.type = 'button';
    jumpEl.className = 'studium-jump';
    jumpEl.dataset.studium = 'jump';
    jumpEl.addEventListener('click', () => {
      const next = markSpots().find(offscreen);
      if (next === undefined) return;
      // 在收着的折叠里：先打开，等排好版再滚过去
      const folds = foldedIn(next);
      for (const d of folds) d.open = true;
      const go = () => {
        next.scrollIntoView({ block: 'center', behavior: 'smooth' });
        flash(next);
      };
      if (folds.length > 0) requestAnimationFrame(go);
      else go();
    });
  }
  // 箭头朝哪：收在折叠里的按最外面那个折叠的位置算
  const above = out.some((el) => (foldedIn(el).at(-1) ?? el).getBoundingClientRect().bottom < 0);
  jumpEl.textContent = `${above ? '↑' : '↓'} 别处改了 ${String(out.length)} 处`;
  if (!jumpEl.isConnected) document.body.append(jumpEl);
}

let jumpQueued = false;
window.addEventListener(
  'scroll',
  () => {
    if (jumpQueued) return;
    jumpQueued = true;
    requestAnimationFrame(() => {
      jumpQueued = false;
      updateJump();
    });
  },
  { passive: true },
);

function mark(el: Element, label: string, cls = 'studium-changed'): void {
  if (el instanceof StudiumFlow || el === document.body) return;
  el.classList.add(cls);
  el.setAttribute('data-studium-mark', label);
  marked.push(el);
}

/**
 * 入口改了：比这次回答开始前与现在的 index.html，找出改到的元素标出来（按结构对；页面脚本自己改过结构的地方可能对不上）。
 * 表画在 <studium-flow> 里，不在 index.html 的原文里，这里不碰。
 */
async function markEntryChanges(since: number): Promise<void> {
  const before = await fetchAt(PAGE_ENTRY, since);
  if (before === undefined) return;
  const now = await fetchNow(PAGE_ENTRY);
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
  diffMark(parse(before), parse(now), document.body);
}

function diffMark(o: Element, n: Element, liveEl: Element | undefined): void {
  if (liveEl === undefined || o.outerHTML === n.outerHTML) return;
  const custom = n.tagName.includes('-');
  if (o.tagName !== n.tagName || custom || !sameAttrs(o, n) || n.children.length === 0) {
    if (visible(liveEl) && liveEl !== document.body) mark(liveEl, '改过');
    return;
  }
  const oKids = [...o.children];
  const nKids = [...n.children];
  const lKids = [...liveEl.children].filter((c) => c.getAttribute('data-studium') === null);
  const left = new Map<string, number>();
  for (const k of oKids) left.set(k.outerHTML, (left.get(k.outerHTML) ?? 0) + 1);
  nKids.forEach((k, i) => {
    const seen = left.get(k.outerHTML) ?? 0;
    if (seen > 0) {
      left.set(k.outerHTML, seen - 1);
      return;
    }
    const same = oKids.length === nKids.length ? oKids[i] : undefined;
    const l = lKids[i];
    if (same !== undefined && same.tagName === k.tagName) diffMark(same, k, l);
    else if (l !== undefined && visible(l)) mark(l, oKids.length < nKids.length ? '新' : '改过');
  });
}

function sameAttrs(a: Element, b: Element): boolean {
  if (a.attributes.length !== b.attributes.length) return false;
  for (const x of a.attributes) if (b.getAttribute(x.name) !== x.value) return false;
  return true;
}

let searchRequest = 0;

function reveal(path: string, text?: string): void {
  if (text !== undefined) {
    const request = ++searchRequest;
    // 搜索跳转优先于此前的阅读位置，以及页面首次打开时的默认落点。
    pendingScroll = undefined;
    userMoved = true;
    document.querySelector('[data-studium="search-status"]')?.remove();
    (CSS as { highlights?: HighlightRegistry }).highlights?.delete('studium-search');
    const seek = (attempt: number) => {
      if (request !== searchRequest) return;
      const node = flowNode(path);
      const targets =
        path === PAGE_ENTRY ? [document.body] : node !== undefined ? [node] : usersOf(path);
      for (const target of targets) {
        const range = findSearchRange(target, text);
        if (range === undefined) continue;
        const start = range.startContainer.parentElement;
        if (start !== null) for (const folded of foldedIn(start)) folded.open = true;
        highlightSearch(range);
        return;
      }
      if (attempt < 6) {
        setTimeout(() => seek(attempt + 1), Math.min(100 * 2 ** attempt, 1200));
      } else {
        const notice = document.createElement('p');
        notice.dataset.studium = 'search-status';
        notice.setAttribute('role', 'status');
        notice.textContent = '这段内容已经变化或收起，当前页面里没有找到。';
        notice.style.cssText =
          'position:fixed;left:1rem;right:1rem;bottom:1rem;padding:.75rem 1rem;border:1px solid var(--studium-border);background:var(--studium-bg);color:var(--studium-fg);z-index:9999;border-radius:.75rem;font-size:.875rem';
        document.body.append(notice);
        setTimeout(() => notice.remove(), 6000);
      }
    };
    seek(0);
    return;
  }
  const el = path === PAGE_ENTRY ? marked.find((m) => visible(m)) : markTargets(path).at(0);
  if (el === undefined) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  flash(el);
}

// ───────────── 选中引用 ─────────────

document.addEventListener('selectionchange', () => {
  const sel = window.getSelection();
  const text = sel?.toString().trim() ?? '';
  if (sel === null || text === '' || sel.rangeCount === 0) {
    post({ kind: 'select', text: '' });
    return;
  }
  const range = sel.getRangeAt(0);
  const start = range.startContainer;
  const el = start instanceof Element ? start : start.parentElement;
  const host = el?.closest<HTMLElement>('[data-studium-src]') ?? document.body;
  const file = host === document.body ? PAGE_ENTRY : host.dataset.studiumSrc || PAGE_ENTRY;
  // 选区前后各十来个字：同一个文件里同样的字出现几次时靠它认是哪一处
  const head = document.createRange();
  head.setStart(host, 0);
  head.setEnd(range.startContainer, range.startOffset);
  const all = host.textContent;
  const from = head.toString().length;
  const to = from + range.toString().length;
  const before = all.slice(Math.max(0, from - 12), from).trim();
  const after = all.slice(to, to + 12).trim();
  post({
    kind: 'select',
    text: text.slice(0, 2000),
    file,
    ...(before !== '' ? { before } : {}),
    ...(after !== '' ? { after } : {}),
  });
});
// 电脑上松开鼠标算选完；手机上长按选字不出 mouseup，靠选区没了时收（同旧学习页）
document.addEventListener('mouseup', () => post({ kind: 'select-end' }));

// ───────────── 收界面的话、起步 ─────────────

window.addEventListener('message', (e) => {
  if (e.source !== window.parent) return;
  const m = pageFrameIn(e.data);
  if (m === undefined) return;
  switch (m.kind) {
    case 'apply':
      void apply(m.line, m.paths);
      break;
    case 'marks':
      void setMarks(m.marks);
      break;
    case 'reveal':
      reveal(m.path, m.text);
      break;
    case 'restore-scroll':
      pendingScroll = { y: m.y };
      if (flowGot && seenSaid !== undefined) settleScroll();
      break;
    case 'theme':
      setTheme(m.dark);
      break;
    case 'live':
      live = m.live;
      break;
    case 'flow': {
      // 正在写的那段刚记成一项：先收掉正在写的那份，免得同一段话闪出两份
      const had = new Set(flowItems.map((it) => it.name));
      if (m.flow.items.some((it) => it.kind === 'say' && !had.has(it.name))) {
        draft = { ...draft, text: '' };
      }
      flowItems = m.flow.items;
      flowGone = m.flow.gone ?? [];
      flowTail = m.flow.tail;
      flowEditable = m.editable;
      flowGot = true;
      renderFlows();
      break;
    }
    case 'draft':
      setDraft(m.text, m.running);
      break;
  }
});

document.addEventListener('DOMContentLoaded', () => {
  injectBaseCss();
  // 内容陆续加载、回答陆续长出来：垫底的空白跟着重算
  let fitQueued = false;
  new ResizeObserver(() => {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      fitTail();
    });
  }).observe(document.body);
  window.addEventListener('resize', fitTail);
  post({ kind: 'ready' });
  // 整页重载是某次改动引起的：滚回原处，等一会儿收齐报错再交回
  if (window.name.startsWith(RELOAD_KEY)) {
    let saved: { line?: unknown; y?: unknown } = {};
    try {
      saved = JSON.parse(window.name.slice(RELOAD_KEY.length)) as typeof saved;
    } catch (e) {
      reportError(`重载前记下的位置读不出来：${e instanceof Error ? e.message : String(e)}`);
    }
    window.name = '';
    // 页面上的表要等界面递来才画出来，那时再滚回原处（settleScroll）
    if (typeof saved.y === 'number') pendingScroll = { y: saved.y };
    if (typeof saved.line === 'number') {
      const line = saved.line;
      const errors: string[] = [];
      collecting = errors;
      setTimeout(() => {
        collecting = undefined;
        post({ kind: 'applied', line, errors });
      }, SETTLE_MS * 2);
    }
  }
});
