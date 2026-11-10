// 标准学习环境的底座（W23，`docs/设计/会话/学习对话.md` §11.2–§11.4；`工单/W23-可编辑的标准学习环境.md` §5）。
// 核心送 index.html 时把这个包插在最前面，先于学习对话写的任何东西执行；学习对话改不了它。它管：
// · <studium-md src>：Markdown + 公式（同界面一套：GFM、中日韩标点旁的加粗、KaTeX），资料出处画成小标签
// · <studium-include src>：插一段 HTML / SVG（里面的脚本照常执行）
// · window.studium：send / setState（学习者在页面上的操作，组件自己写明才递）、math（KaTeX 渲染一块）
// · 报错递给界面；学习者选中的文字递给界面（收进输入框）；颜色跟界面的浅色 / 深色，换了不重载
// · 按改动局部刷新（界面递来 apply）：.md 只重画用到它的地方、样式表换掉、include 与图片只换那一处；入口、脚本、数据整页重载
// · 改动标记（界面递来 marks）：改到的地方加边框和小标；.md 要对比时删掉的划线、新加的标出（比这次回答开始前的样子）
// 不采集滚动、停留、展开折叠这类机械动作（§11.4）。
import renderMathInElement from 'katex/contrib/auto-render';
import { useState, type ReactNode } from 'react';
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
  pageExt,
  pageFrameIn,
  type PageFrameOut,
  type PageMark,
} from '../shared/page-env.ts';
import { prepareMath } from '../ui/lib/math.ts';
import { textChanges } from '../ui/text-changes.ts';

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

window.addEventListener(
  'error',
  (e) => {
    // 资源没加载到（图片、样式、脚本）：事件挂在元素上，不冒泡，捕获阶段才接得到
    const t = e.target;
    if (t instanceof HTMLElement && t !== document.documentElement) {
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
.studium-changed { outline: 2px solid var(--studium-accent); outline-offset: 6px; border-radius: 3px; scroll-margin: 3rem; }
studium-md.studium-changed, studium-include.studium-changed, div.studium-changed, section.studium-changed, p.studium-changed { position: relative; }
.studium-changed[data-studium-mark]::before {
  content: attr(data-studium-mark); position: absolute; top: -1.15em; inset-inline-end: 0; z-index: 1;
  font: 600 11px/1.6 system-ui, sans-serif; padding: 0 7px; border-radius: 9px;
  background: var(--studium-accent); color: #fff; pointer-events: none;
}
.studium-flash { animation: studium-flash 1.6s ease-out 1; }
@keyframes studium-flash { from { background-color: color-mix(in srgb, var(--studium-accent) 22%, transparent); } to { background-color: transparent; } }
.studium-del { color: var(--studium-muted); text-decoration: line-through; }
.studium-ins { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; }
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

function Md(props: { text: string }) {
  const { text, cites } = linkCites(props.text);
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
    <Markdown remarkPlugins={REMARK} rehypePlugins={[rehypeKatex]} components={components}>
      {prepareMath(text, false)}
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

/** 前后对比：这次回答开始前 → 现在；同的照常、删掉的划线、新加的标出。 */
function Diff(props: { before: string; after: string }) {
  const parts: ReactNode[] = textChanges(props.before, props.after).map((c, i) =>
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

  static get observedAttributes(): string[] {
    return ['src'];
  }

  get path(): string | undefined {
    const src = this.getAttribute('src');
    return src === null ? undefined : pathOf(src);
  }

  connectedCallback(): void {
    this.dataset.studiumSrc = this.path ?? '';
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

  /** 设对比的“之前”（undefined = 不对比）。 */
  setBefore(before: string | undefined): void {
    this.mdBefore = before;
    this.render();
  }

  private render(): void {
    this.mdRoot ??= createRoot(this);
    if (this.mdFailed !== undefined) {
      this.mdRoot.render(<p className="studium-missing">（{this.mdFailed}）</p>);
      return;
    }
    if (this.mdText === undefined) return;
    this.mdRoot.render(
      this.mdBefore !== undefined ? (
        <Diff before={this.mdBefore} after={this.mdText} />
      ) : (
        <Md text={this.mdText} />
      ),
    );
  }
}

// ───────────── <studium-include> ─────────────

class StudiumInclude extends HTMLElement {
  static get observedAttributes(): string[] {
    return ['src'];
  }

  get path(): string | undefined {
    const src = this.getAttribute('src');
    return src === null ? undefined : pathOf(src);
  }

  connectedCallback(): void {
    this.dataset.studiumSrc = this.path ?? '';
    void this.load();
  }

  attributeChangedCallback(): void {
    if (!this.isConnected) return;
    this.dataset.studiumSrc = this.path ?? '';
    void this.load();
  }

  async load(): Promise<void> {
    const path = this.path;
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
  }
}

customElements.define('studium-md', StudiumMd);
customElements.define('studium-include', StudiumInclude);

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

// ───────────── 改动标记 ─────────────

let marked: Element[] = [];
let comparing: StudiumMd[] = [];

async function setMarks(marks: PageMark[]): Promise<void> {
  for (const el of marked) {
    el.classList.remove('studium-changed');
    el.removeAttribute('data-studium-mark');
  }
  marked = [];
  const stillComparing = new Set<StudiumMd>();
  for (const m of marks) {
    if (m.deleted) continue;
    if (m.path === PAGE_ENTRY) {
      if (m.existed) await markEntryChanges(m.since);
      continue;
    }
    for (const el of usersOf(m.path)) {
      if (!visible(el)) continue;
      mark(el, m.existed ? '刚改' : '新');
      if (el instanceof StudiumMd && m.compare && m.existed && pageExt(m.path) === '.md') {
        stillComparing.add(el);
        el.setBefore(await fetchAt(m.path, m.since));
      }
    }
  }
  for (const el of comparing) if (!stillComparing.has(el)) el.setBefore(undefined);
  comparing = [...stillComparing];
}

function mark(el: Element, label: string): void {
  el.classList.add('studium-changed');
  el.setAttribute('data-studium-mark', label);
  marked.push(el);
}

/**
 * 入口改了：比这次回答开始前与现在的 index.html，找出改到的元素标出来（按结构对；页面脚本自己改过结构的地方可能对不上，
 * 界面上的“刚改了”条兜底）。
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
    if (visible(liveEl) && liveEl !== document.body) mark(liveEl, '刚改');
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
    else if (l !== undefined && visible(l)) mark(l, oKids.length < nKids.length ? '新' : '刚改');
  });
}

function sameAttrs(a: Element, b: Element): boolean {
  if (a.attributes.length !== b.attributes.length) return false;
  for (const x of a.attributes) if (b.getAttribute(x.name) !== x.value) return false;
  return true;
}

function reveal(path: string): void {
  const el =
    path === PAGE_ENTRY ? marked.find((m) => visible(m)) : usersOf(path).find((u) => visible(u));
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
      reveal(m.path);
      break;
    case 'theme':
      setTheme(m.dark);
      break;
    case 'live':
      live = m.live;
      break;
  }
});

document.addEventListener('DOMContentLoaded', () => {
  injectBaseCss();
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
    if (typeof saved.y === 'number') window.scrollTo(0, saved.y);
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
