// 块页面的底座（块页面 §2–§5）。核心送的页面外壳只有一个空的 <main>，这个包先于任何块执行，学习对话改不了它。它管：
// · 按界面递来的树画块（tree）：md 用 Markdown + 公式（同界面一套：GFM、中日韩标点旁的加粗、KaTeX），资料出处画成小标签；
//   html 片段插进页面（脚本照常执行，出处画成小标签）；图；组（可收起的 <details>，可并排）；学习者的话。已画过的块
//   挪动时只挪节点、不重建（交互状态留着），内容版本变了才重画；画好后对每个新生效的操作行回一个 applied（带报错）。
// · 正在写的块（draft）：按目标显示在页面上，写完生效后换成真的块；整块改写时盖在原块上。
// · 改动标记（marks）：左边一道竖线加小字（新 / 改过 / 挪过 / 并入）；文字标到段，compare 时删掉的也划线；拿掉的块原处留一行；
//   不在视野里的给“别处改了 N 处”。
// · window.studium：send / setState（学习者在交互块上的操作；没写 from 时按他刚碰过的块认）、math（KaTeX 渲染一块）。
// · 报错递给界面（尽量认出是哪一块）；学习者选中的文字递给界面（带块名与版本）；颜色跟界面的浅色 / 深色，换了不重载。
// 滚动位置只交外壳在本地恢复阅读，不交给模型或写入学习正本；停留、展开折叠不采集（块页面 §5）。组的收起各设备自己记，
// 模型改了收起才跟着改。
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
  hashPath,
  pageFrameIn,
  type BlockContent,
  type BlockView,
  type PageDraft,
  type PageFrameOut,
  type PageGone,
  type PageMark,
  type PageView,
} from '../shared/page-blocks.ts';
import { prepareMath } from '../ui/lib/math.ts';
import { blockChanges, changedLines } from '../ui/text-changes.ts';
import type { MessageImage } from '../shared/protocol-images.ts';
import { findSearchRange, highlightSearch } from './search.ts';

// ───────────── 地址 ─────────────

/** 这一版页面的根（…/now/ 或 …/at-N/）与这次学习的根（…/<钥>/）。 */
const ROOT = new URL('./', location.href);
const BASE = new URL('../', ROOT);
const params = new URLSearchParams(location.search);
let live = params.get('live') === '1';

/** 页面里的一个地址 → 辅助文件路径；不是这一版页面里的返回 undefined。 */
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

const contentCache = new Map<string, Promise<string>>();

/** 一块的一版内容（按指纹取的永远不变，取过就记着）。 */
function fetchContent(c: BlockContent, kind: BlockView['kind']): Promise<string> {
  if (c.text !== undefined) return Promise.resolve(c.text);
  const p = hashPath(c, kind);
  if (p === undefined) return Promise.resolve('');
  let got = contentCache.get(p);
  if (got === undefined) {
    got = fetch(new URL(p, BASE)).then((r) => {
      if (!r.ok) throw new Error(`加载不到第 ${p} 份内容`);
      return r.text();
    });
    got.catch(() => contentCache.delete(p));
    contentCache.set(p, got);
  }
  return got;
}

// ───────────── 和界面说话 ─────────────

function post(m: PageFrameOut): void {
  window.parent.postMessage({ ...m, studium: 1 }, '*');
}

/** 正在应用一次改动时收的报错（画好后交回给工具结果）。 */
let collecting: string[] | undefined;
/** 正在执行哪一块的脚本（同步执行时出的错认得出是哪块）。 */
let runningBlock: string | undefined;
/** 学习者刚碰过的块与时间（交互里出的错、没写 from 的 send 按它认）。 */
let touched: { id: string; at: number } | undefined;

function blockOfError(): string | undefined {
  if (runningBlock !== undefined) return runningBlock;
  if (touched !== undefined && Date.now() - touched.at < 3000) return touched.id;
  return undefined;
}

function reportError(message: string, block = blockOfError()): void {
  const text = message.slice(0, 2000);
  collecting?.push(block !== undefined ? `${block}：${text}` : text);
  const v = block !== undefined ? view?.blocks[block]?.version : undefined;
  post({
    kind: 'error',
    message: text,
    ...(block !== undefined ? { block } : {}),
    ...(v !== undefined ? { version: v } : {}),
  });
}

for (const ev of ['pointerdown', 'keydown', 'input', 'change']) {
  document.addEventListener(
    ev,
    (e) => {
      const t = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-block]') : null;
      if (t?.dataset.block !== undefined) touched = { id: t.dataset.block, at: Date.now() };
    },
    { capture: true, passive: true },
  );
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
      if (isCloudflareBeacon(t)) return;
      const src = t.getAttribute('src') ?? t.getAttribute('href') ?? '';
      const host = t.closest<HTMLElement>('[data-block]')?.dataset.block;
      reportError(`加载不到 ${pathOf(src) ?? src}`, host);
      return;
    }
    const at = e.lineno ? `（第 ${String(e.lineno)} 行）` : '';
    const err: unknown = e.error;
    reportError(`${err instanceof Error && err.stack !== undefined ? err.stack : e.message}${at}`);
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

function fromOf(opts: { from?: unknown } | undefined): { from?: string } {
  if (typeof opts?.from === 'string') return { from: opts.from.slice(0, 40) };
  const b = blockOfError();
  return b !== undefined ? { from: b } : {};
}

window.studium = {
  send(text, opts) {
    if (!live) return;
    post({
      kind: 'action',
      text: String(text).slice(0, 1000),
      wait: opts?.wait === true,
      ...fromOf(opts),
    });
  },
  setState(text, opts) {
    if (!live) return;
    post({ kind: 'state', text: String(text).slice(0, 1000), ...fromOf(opts) });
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

/** 界面上调的文字大小：改 <html> 的字号，页面里按 rem 定的字一起变（正文是 1rem）。 */
function setTextSize(px: number | undefined): void {
  const s = document.documentElement.style;
  if (px === undefined || !Number.isFinite(px) || px < 10 || px > 32) s.removeProperty('font-size');
  else s.fontSize = `${String(px)}px`;
}
setTextSize(Number(params.get('size') ?? '') || undefined);

const BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0; background: var(--studium-bg); color: var(--studium-fg);
  font: 1rem/1.75 -apple-system, BlinkMacSystemFont, 'Inter Variable', 'Segoe UI', system-ui, 'PingFang SC', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif;
}
.page { max-width: 46rem; margin: 0 auto; padding: 1.25rem 1rem 2rem; display: flex; flex-direction: column; gap: 1.25rem; }
.page > *, .studium-group-body > * { min-width: 0; }
h1, h2, h3 { line-height: 1.35; margin: 1.2em 0 0.5em; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.25rem; } h3 { font-size: 1.08rem; }
.studium-block > :first-child { margin-top: 0; }
.studium-block > :last-child { margin-bottom: 0; }
p { margin: 0.6em 0; }
a { color: var(--studium-accent); }
ul, ol { padding-inline-start: 1.4em; }
blockquote { margin: 0.8em 0; padding: 0.2em 1em; border-inline-start: 3px solid var(--studium-border); color: var(--studium-muted); }
code { font-family: ui-monospace, 'Maple Mono', Menlo, monospace; font-size: 0.92em; }
pre { overflow-x: auto; padding: 0.8em 1em; border: 1px solid var(--studium-border); border-radius: 8px; }
table { border-collapse: collapse; margin: 0.8em 0; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--studium-border); padding: 0.35em 0.7em; }
img, svg, video, canvas { max-width: 100%; height: auto; }
.katex-display { overflow-x: auto; overflow-y: hidden; padding: 0.2em 0; }
hr { border: 0; border-top: 1px solid var(--studium-border); margin: 1.5em 0; }
details > summary { cursor: pointer; color: var(--studium-muted); }
::highlight(studium-search) { background: #f6d86b; color: #241c08; }
.studium-block { display: block; min-width: 0; scroll-margin: 3rem; }
.studium-group { border-inline-start: 2px solid var(--studium-border); padding-inline-start: 0.85rem; }
.studium-group > summary { font-size: 0.9rem; font-weight: 600; margin-bottom: 0.4rem; }
.studium-group:not([open]) > summary { margin-bottom: 0; }
.studium-group-body { display: flex; flex-direction: column; gap: 1.25rem; }
.studium-group-body[data-layout="row"] { flex-direction: row; flex-wrap: wrap; align-items: flex-start; }
.studium-group-body[data-layout="row"] > * { flex: 1 1 15rem; }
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
.studium-said-original { align-self: stretch; color: var(--studium-muted); font-size: 0.9rem; border-inline-start: 2px solid var(--studium-border); padding-inline-start: 0.75em; white-space: pre-wrap; }
.studium-said-edit { display: flex; flex-direction: column; align-items: flex-end; gap: 0.4rem; width: min(36rem, 100%); align-self: flex-end; }
.studium-said-edit textarea { width: 100%; box-sizing: border-box; font: inherit; color: inherit; background: transparent; border: 1px solid var(--studium-border); border-radius: 0.75rem; padding: 0.5rem 0.75rem; }
.studium-said-edit div { display: flex; gap: 0.75rem; }
.studium-draft { opacity: 0.85; }
.studium-draft-note { color: var(--studium-muted); font-size: 0.9em; }
.studium-replacing { opacity: 0.35; }
.studium-wait { color: var(--studium-muted); letter-spacing: 0.2em; animation: studium-pulse 1.2s ease-in-out infinite; }
@keyframes studium-pulse { 50% { opacity: 0.3; } }
.studium-tail { display: block; }
.studium-jump {
  position: fixed; inset-inline-end: 1rem; bottom: 1rem; z-index: 10; cursor: pointer;
  font: 600 12px/2 system-ui, sans-serif; padding: 0 12px; border: 0; border-radius: 999px;
  background: var(--studium-accent); color: #fff; box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
}
.studium-changed, .studium-changed-all { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; }
.studium-said.studium-changed { border-inline-start: 0; padding-inline-start: 0; }
.studium-said.studium-changed .studium-said-box { box-shadow: inset 3px 0 0 var(--studium-accent); }
.studium-gone { border-inline-start: 3px solid var(--studium-accent); padding-inline-start: 0.75em; color: var(--studium-muted); font-size: 0.85em; scroll-margin: 3rem; }
tr.studium-ins { border-inline-start: 0; }
tr.studium-ins > :first-child { box-shadow: inset 3px 0 0 var(--studium-accent); }
.studium-changed, .studium-changed-text { position: relative; }
.studium-changed[data-studium-mark]::before, .studium-changed-text[data-studium-mark]::before {
  content: attr(data-studium-mark); position: absolute; top: -1.3em; inset-inline-start: 0; z-index: 1;
  font: 600 11px/1.6 system-ui, sans-serif; color: var(--studium-accent); pointer-events: none;
}
.studium-said.studium-changed[data-studium-mark]::before { inset-inline-start: auto; inset-inline-end: 0; }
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

// ───────────── Markdown ─────────────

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

// ───────────── HTML 块里的出处 ─────────────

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

// ───────────── 学习者附的图、原样文字 ─────────────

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

// ───────────── 块树 ─────────────

let view: PageView | undefined;
let editable: number | undefined;
let drafts: PageDraft[] = [];
let running = false;
let marks: PageMark[] = [];
let gone: PageGone[] = [];
/** 每块的元素（组是 <details>，孩子在它的 .studium-group-body 里）。 */
const els = new Map<string, HTMLElement>();
/** 每块上次画的样子（一样就不重画）。 */
const drawn = new Map<string, string>();
const roots = new WeakMap<Element, Root>();
/** 文字块的对比状态：改之前的内容、要不要连删掉的也显示。 */
const before = new Map<string, { text: string; compare: boolean }>();
/** 组上次由模型定的收起（变了才盖掉学习者在这台设备上的开合）。 */
const modelFolded = new Map<string, boolean>();
/** 正在写的块的元素。 */
const draftEls = new Map<string, HTMLElement>();
const goneEls = new Map<string, HTMLElement>();
const waitEl = document.createElement('div');
waitEl.className = 'studium-wait';
waitEl.dataset.studiumNode = 'wait';
waitEl.textContent = '···';
const tailEl = document.createElement('div');
tailEl.className = 'studium-tail';
tailEl.dataset.studium = 'tail';
tailEl.setAttribute('aria-hidden', 'true');

function rootEl(): HTMLElement {
  let el = document.querySelector<HTMLElement>('[data-studium="root"]');
  if (el === null) {
    el = document.createElement('main');
    el.className = 'page';
    el.dataset.studium = 'root';
    document.body.append(el);
  }
  return el;
}

function rootOf(el: Element): Root {
  let r = roots.get(el);
  if (r === undefined) {
    r = createRoot(el);
    roots.set(el, r);
  }
  return r;
}

/** 块的孩子装在哪个元素里（页面本身 = <main>）。 */
function containerOf(parent: string): HTMLElement | undefined {
  if (parent === '') return rootEl();
  return els.get(parent)?.querySelector<HTMLElement>(':scope > .studium-group-body') ?? undefined;
}

function makeBlock(b: BlockView): HTMLElement {
  let el: HTMLElement;
  if (b.kind === 'group') {
    const d = document.createElement('details');
    d.className = 'studium-block studium-group';
    const sum = document.createElement('summary');
    const body = document.createElement('div');
    body.className = 'studium-group-body';
    d.append(sum, body);
    d.open = b.collapsed !== true;
    el = d;
  } else {
    el = document.createElement('div');
    el.className = `studium-block studium-k-${b.kind}${b.kind === 'learner' ? ' studium-said' : ''}`;
  }
  el.dataset.block = b.id;
  el.dataset.kind = b.kind;
  els.set(b.id, el);
  return el;
}

function dropBlock(id: string): void {
  const el = els.get(id);
  els.delete(id);
  drawn.delete(id);
  before.delete(id);
  if (el === undefined) return;
  for (const inner of el.querySelectorAll('[data-block]')) roots.get(inner)?.unmount();
  roots.get(el)?.unmount();
  roots.delete(el);
  el.remove();
}

/** 画一块的内容（版本或显示条件变了才画）；返回内容画完的时刻。 */
function drawBlock(el: HTMLElement, b: BlockView): Promise<void> | undefined {
  el.dataset.version = String(b.version);
  if (b.kind === 'group') {
    const sum = el.querySelector(':scope > summary');
    if (sum !== null) sum.textContent = b.title ?? '一组';
    const body = el.querySelector<HTMLElement>(':scope > .studium-group-body');
    if (body !== null) body.dataset.layout = b.layout === 'row' ? 'row' : 'column';
    const folded = b.collapsed === true;
    if (modelFolded.get(b.id) !== folded) {
      modelFolded.set(b.id, folded);
      (el as HTMLDetailsElement).open = !folded;
    }
    return undefined;
  }
  const cmp = before.get(b.id);
  const sig = JSON.stringify([
    b.kind,
    b.version,
    b.content,
    b.learner,
    b.kind === 'learner' && editable === b.learner?.line,
    cmp,
  ]);
  if (drawn.get(b.id) === sig) return undefined;
  drawn.set(b.id, sig);
  if (b.kind === 'learner') {
    const run = async () => {
      const shown = b.learner?.revised === true ? await fetchContent(b.content, 'md') : undefined;
      if (drawn.get(b.id) !== sig || els.get(b.id) !== el) return;
      rootOf(el).render(
        <Said
          block={b}
          shown={shown}
          editable={b.learner !== undefined && editable === b.learner.line}
        />,
      );
    };
    return run().catch((e: unknown) =>
      reportError(e instanceof Error ? e.message : String(e), b.id),
    );
  }
  if (b.kind === 'image') {
    const p = hashPath(b.content, 'image');
    el.replaceChildren();
    if (p === undefined) return undefined;
    const img = document.createElement('img');
    img.alt = '';
    img.src = new URL(p, BASE).href;
    el.append(img);
    return new Promise((done) => {
      img.addEventListener('load', () => done(), { once: true });
      img.addEventListener('error', () => done(), { once: true });
    });
  }
  const run = async () => {
    let text: string;
    try {
      text = await fetchContent(b.content, b.kind);
    } catch (e) {
      if (drawn.get(b.id) !== sig || els.get(b.id) !== el) return;
      const msg = e instanceof Error ? e.message : String(e);
      reportError(msg, b.id);
      rootOf(el).render(<p className="studium-missing">（{msg}）</p>);
      return;
    }
    if (drawn.get(b.id) !== sig || els.get(b.id) !== el) return;
    if (b.kind === 'md') {
      // 只删了东西、又不显示删掉的：没有哪一段可标，整块标出来（改动不能看不出）
      el.classList.toggle(
        'studium-changed-all',
        cmp !== undefined &&
          !cmp.compare &&
          cmp.text !== text &&
          changedLines(prepareMd(cmp.text).text, prepareMd(text).text).size === 0,
      );
      rootOf(el).render(
        cmp !== undefined ? (
          <Diff before={cmp.text} after={text} showDeleted={cmp.compare} />
        ) : (
          <Md text={text} />
        ),
      );
      return;
    }
    // html：插进页面，脚本照原样换一份新的才执行
    el.innerHTML = text;
    for (const old of [...el.querySelectorAll('script')]) {
      const s = document.createElement('script');
      for (const a of old.attributes) s.setAttribute(a.name, a.value);
      s.textContent = old.textContent;
      runningBlock = b.id;
      try {
        old.replaceWith(s);
      } finally {
        runningBlock = undefined;
      }
    }
    window.studium.math(el);
    renderHtmlCites(el);
  };
  return run();
}

/** 正在写的块。 */
function drawDraft(d: PageDraft): HTMLElement {
  let el = draftEls.get(d.key);
  if (el === undefined) {
    el = document.createElement('div');
    el.className = 'studium-block studium-draft';
    el.dataset.studiumNode = `draft:${d.key}`;
    draftEls.set(d.key, el);
  }
  const sig = `${d.kind}:${d.text}`;
  if (drawn.get(`~${d.key}`) !== sig) {
    drawn.set(`~${d.key}`, sig);
    rootOf(el).render(
      d.kind === 'md' && d.text.trim() !== '' ? (
        <Md text={d.text} />
      ) : (
        <p className="studium-draft-note">
          {d.kind === 'html' ? '正在写一段可操作的内容…' : d.kind === 'image' ? '正在画图…' : '···'}
        </p>
      ),
    );
  }
  return el;
}

function drawGone(g: PageGone): HTMLElement {
  let el = goneEls.get(g.id);
  if (el === undefined) {
    el = document.createElement('div');
    el.className = 'studium-gone';
    el.dataset.studiumNode = `gone:${g.id}`;
    goneEls.set(g.id, el);
  }
  el.textContent = `这里拿掉了：${g.what}`;
  return el;
}

/** 把一个容器排成 want 这几个节点：已有的不动、不重建，只插新的、挪过的；别的不归这里管的节点不碰。 */
function arrange(container: HTMLElement, want: HTMLElement[]): void {
  const managed = (el: Element | null): Element | null => {
    let cur = el;
    while (
      cur !== null &&
      (!(cur instanceof HTMLElement) ||
        (cur.dataset.block === undefined && cur.dataset.studiumNode === undefined))
    ) {
      cur = cur.nextElementSibling;
    }
    return cur;
  };
  let ref = managed(container.firstElementChild);
  for (const n of want) {
    if (n === ref) ref = managed(ref.nextElementSibling);
    else container.insertBefore(n, ref);
  }
  // 剩下的、不在这里的：等全部排完再统一收（别的容器可能要它）
  while (ref !== null) {
    const next = managed(ref.nextElementSibling);
    if (!want.includes(ref as HTMLElement)) ref.remove();
    ref = next;
  }
}

/** 一个父亲下面要摆的节点：块、拿掉的块留的一行、正在写的块、等待的点。 */
function nodesFor(parent: string, ids: string[]): HTMLElement[] {
  const list: { key: string; el: HTMLElement }[] = [];
  for (const id of ids) {
    const el = els.get(id);
    if (el !== undefined) list.push({ key: id, el });
  }
  const insertAfter = (after: string | null, key: string, el: HTMLElement) => {
    const i = after === null ? -1 : list.findIndex((x) => x.key === after);
    if (after !== null && i < 0) list.push({ key, el });
    else list.splice(i + 1, 0, { key, el });
  };
  for (const g of gone) if (g.parent === parent) insertAfter(g.after, `~gone:${g.id}`, drawGone(g));
  for (const d of drafts) {
    if (
      d.parent !== parent &&
      !(d.parent !== '' && containerOf(d.parent) === undefined && parent === '')
    )
      continue;
    insertAfter(d.after, d.key, drawDraft(d));
  }
  const c = view?.cursor;
  if (running && drafts.length === 0 && c !== undefined && c.parent === parent) {
    insertAfter(c.after, '~wait', waitEl);
  }
  return list.map((x) => x.el);
}

let seenLearner: Set<string> | undefined;

/** 按现在的树画一遍；返回各块内容画完的时刻。 */
function render(): Promise<void>[] {
  const v = view;
  if (v === undefined || document.readyState === 'loading') return [];
  const work: Promise<void>[] = [];
  // 不在树里的块收掉
  for (const id of [...els.keys()]) {
    const b = v.blocks[id];
    if (b === undefined || els.get(id)?.dataset.kind !== b.kind) dropBlock(id);
  }
  for (const b of Object.values(v.blocks)) if (!els.has(b.id)) makeBlock(b);
  // 先摆位置（新的块接上页面后脚本才执行），再画内容
  const place = (parent: string, ids: string[]) => {
    const c = containerOf(parent);
    if (c === undefined) return;
    arrange(c, nodesFor(parent, ids));
    for (const id of ids) {
      const b = v.blocks[id];
      if (b?.kind === 'group') place(id, b.children ?? []);
    }
  };
  place('', v.root);
  for (const [k, el] of draftEls) {
    if (!drafts.some((d) => d.key === k)) {
      roots.get(el)?.unmount();
      roots.delete(el);
      el.remove();
      draftEls.delete(k);
      drawn.delete(`~${k}`);
    }
  }
  for (const [k, el] of goneEls) {
    if (!gone.some((g) => g.id === k)) {
      el.remove();
      goneEls.delete(k);
    }
  }
  if (!running || drafts.length > 0) waitEl.remove();
  const replacing = new Set(drafts.flatMap((d) => (d.replaces !== undefined ? [d.replaces] : [])));
  for (const b of Object.values(v.blocks)) {
    const el = els.get(b.id);
    if (el === undefined) continue;
    el.classList.toggle('studium-replacing', replacing.has(b.id));
    const p = drawBlock(el, b);
    if (p !== undefined) work.push(p);
  }
  syncStyle(v.assets);
  if (tailEl.parentElement !== document.body || document.body.lastElementChild !== tailEl) {
    document.body.append(tailEl);
  }
  fitTail();
  // 他刚说的那句：说在最后就滚到顶上，回答在下面接着长（不追着滚）；说在页面中间就只把那句带进视野。
  const learners = Object.values(v.blocks).filter((b) => b.kind === 'learner');
  if (seenLearner === undefined) {
    seenLearner = new Set(learners.map((b) => b.id));
    settleScroll();
  } else {
    const fresh = learners.filter((b) => !seenLearner?.has(b.id)).at(-1);
    for (const b of learners) seenLearner.add(b.id);
    if (fresh !== undefined) {
      userMoved = false;
      const atEnd = v.root.at(-1) === fresh.id;
      els.get(fresh.id)?.scrollIntoView({ block: atEnd ? 'start' : 'nearest', behavior: 'smooth' });
    }
  }
  updateJump();
  return work;
}

/** 页面级样式（辅助文件 style.css）：有就挂上，换了版本就换地址。 */
function syncStyle(assets: Record<string, string>): void {
  let link = document.querySelector<HTMLLinkElement>('link[data-studium="style"]');
  const hash = assets['style.css'];
  if (hash === undefined) {
    link?.remove();
    return;
  }
  if (link === null) {
    link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.studium = 'style';
    document.head.append(link);
  }
  const href = new URL(`style.css?v=${hash.slice(0, 12)}`, ROOT).href;
  if (link.href !== href) link.href = href;
}

const SETTLE_MS = 600;
/** 整页重载前记下的：哪几次改动、滚到哪（window.name 跨重载还在）。 */
const RELOAD_KEY = 'studium-reload:';

/** 收到新的树：画好、等内容加载完，给每个新生效的操作行回 applied。辅助脚本或数据换了，整页重载才换得上。 */
async function applyTree(next: PageView, lines: number[]): Promise<void> {
  const prev = view;
  view = next;
  if (prev !== undefined && lines.length > 0) {
    const changed = Object.keys({ ...prev.assets, ...next.assets }).filter(
      (p) => prev.assets[p] !== next.assets[p] && p !== 'style.css',
    );
    const used = await Promise.all(
      Object.values(next.blocks)
        .filter((b) => b.kind === 'html')
        .map(async (b) => {
          const t = await fetchContent(b.content, 'html').catch(() => '');
          return changed.some((p) => t.includes(p));
        }),
    );
    if (used.some(Boolean)) {
      window.name = `${RELOAD_KEY}${JSON.stringify({ lines, y: window.scrollY })}`;
      location.reload();
      return;
    }
  }
  const errors: string[] = [];
  if (lines.length > 0) collecting = errors;
  const work = render();
  setMarks();
  if (lines.length === 0) return;
  await Promise.all(work);
  await sleep(SETTLE_MS);
  collecting = undefined;
  for (const line of lines) post({ kind: 'applied', line, errors });
  for (const id of new Set(lines.length > 0 ? changedIds(prev, next) : [])) {
    const el = els.get(id);
    if (el !== undefined && visible(el)) flash(el);
  }
}

function changedIds(prev: PageView | undefined, next: PageView): string[] {
  if (prev === undefined) return [];
  return Object.values(next.blocks)
    .filter((b) => prev.blocks[b.id]?.version !== b.version && b.reply !== true)
    .map((b) => b.id);
}

function visible(el: Element): boolean {
  return el.getClientRects().length > 0;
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

// ───────────── 学习者的话 ─────────────

/** 学习者的一句话：原话（或整理过的样子，原话可以点开看）照样显示，不按 Markdown 画，公式照常渲染。 */
function Said(props: { block: BlockView; shown: string | undefined; editable: boolean }) {
  const { block, shown, editable: canEdit } = props;
  const info = block.learner;
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [original, setOriginal] = useState(false);
  if (info === undefined) return null;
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
  const text = shown ?? info.original;
  return (
    <>
      <div className="studium-said-box">
        {info.op !== undefined && <span className="studium-said-meta">在「{info.op}」上</span>}
        {(info.quotes ?? []).map((q, i) => (
          <span key={i} className="studium-said-meta studium-said-quote">
            {q}
          </span>
        ))}
        {info.images !== undefined && info.images.length > 0 && (
          <div className="studium-said-images">
            {info.images.map((image) => (
              <SaidImage key={image.id} image={image} />
            ))}
          </div>
        )}
        <MathText key={text} className="studium-said-text" text={text} />
      </div>
      {shown !== undefined && (
        <button type="button" className="studium-said-tool" onClick={() => setOriginal((o) => !o)}>
          {original ? '收起原话' : '整理过 · 看原话'}
        </button>
      )}
      {shown !== undefined && original && (
        <MathText key={info.original} className="studium-said-original" text={info.original} />
      )}
      {canEdit && (
        <button
          type="button"
          className="studium-said-tool"
          onClick={() => setEditing(info.original)}
        >
          改这句
        </button>
      )}
    </>
  );
}

// ───────────── 改动标记 ─────────────

let marked: Element[] = [];
const LABEL: Record<PageMark['label'], string> = {
  new: '新',
  changed: '改过',
  moved: '挪过',
  merged: '并入',
};

function setMarks(): void {
  for (const el of marked) {
    el.classList.remove('studium-changed', 'studium-changed-text');
    el.removeAttribute('data-studium-mark');
  }
  marked = [];
  const v = view;
  if (v === undefined) return;
  const still = new Set<string>();
  for (const m of marks) {
    const el = els.get(m.id);
    const b = v.blocks[m.id];
    if (el === undefined || b === undefined) continue;
    if (
      b.kind === 'md' &&
      (m.label === 'changed' || m.label === 'merged') &&
      m.before !== undefined
    ) {
      still.add(m.id);
      const compare = m.compare === true;
      void fetchContent(m.before, 'md')
        .then((text) => {
          const had = before.get(m.id);
          if (had?.text === text && had.compare === compare) return;
          before.set(m.id, { text, compare });
          void drawBlock(el, b);
        })
        .catch((e: unknown) => reportError(e instanceof Error ? e.message : String(e), m.id));
      mark(el, LABEL[m.label], 'studium-changed-text');
      continue;
    }
    mark(el, LABEL[m.label], 'studium-changed');
  }
  for (const id of [...before.keys()]) {
    if (still.has(id)) continue;
    before.delete(id);
    const el = els.get(id);
    const b = v.blocks[id];
    if (el !== undefined && b !== undefined) void drawBlock(el, b);
  }
  updateJump();
}

function mark(el: Element, label: string, cls: string): void {
  el.classList.add(cls);
  el.setAttribute('data-studium-mark', label);
  marked.push(el);
}

/** 标出来的改动不在屏幕里时，角上给一个跳过去的入口（改动必须找得到）；都在屏幕里、或没有改动时不出现。 */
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

/** 现在标着的地方：改过、挪过、新放的（文字落在第一段改过的地方），加上拿掉的块留的一行。 */
function markSpots(): Element[] {
  return [...marked, ...goneEls.values()]
    .filter((el) => el.isConnected)
    .map((el) => el.querySelector('.studium-ins') ?? el);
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
      // 在收着的组里：先打开，等排好版再滚过去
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

// ───────────── 滚动 ─────────────

/** 他最近说的那句（按说话的先后，不按在页面上的位置）。 */
function lastSaid(): Element | undefined {
  let last: BlockView | undefined;
  for (const b of Object.values(view?.blocks ?? {}))
    if (
      b.learner !== undefined &&
      (last?.learner === undefined || b.learner.line >= last.learner.line)
    )
      last = b;
  return last !== undefined ? els.get(last.id) : undefined;
}

/**
 * 垫底的空白：让他最后说的那句能滚到屏幕顶上（回答还短时页面不够长）。回答长出来，空白就缩回去。只按元素位置算。
 */
function fitTail(): void {
  if (!tailEl.isConnected) return;
  const said = lastSaid();
  const cur = tailEl.offsetHeight;
  let need = 0;
  if (said !== undefined && said.isConnected) {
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

// ───────────── 定位（搜索、跳到某块）─────────────

let searchRequest = 0;

function reveal(id: string, text?: string): void {
  if (text !== undefined) {
    const request = ++searchRequest;
    // 搜索跳转优先于此前的阅读位置，以及页面首次打开时的默认落点。
    pendingScroll = undefined;
    userMoved = true;
    document.querySelector('[data-studium="search-status"]')?.remove();
    (CSS as { highlights?: HighlightRegistry }).highlights?.delete('studium-search');
    const seek = (attempt: number) => {
      if (request !== searchRequest) return;
      const target = els.get(id);
      const range = target !== undefined ? findSearchRange(target, text) : undefined;
      if (range !== undefined) {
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
  const el = els.get(id);
  if (el === undefined) return;
  for (const d of foldedIn(el)) d.open = true;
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
  const host = el?.closest<HTMLElement>('[data-block]') ?? null;
  const id = host?.dataset.block;
  const version = host?.dataset.version !== undefined ? Number(host.dataset.version) : undefined;
  // 选区前后各十来个字：同一块里同样的字出现几次时靠它认是哪一处
  const box = host ?? document.body;
  const head = document.createRange();
  head.setStart(box, 0);
  head.setEnd(range.startContainer, range.startOffset);
  const all = box.textContent;
  const from = head.toString().length;
  const to = from + range.toString().length;
  const pre = all.slice(Math.max(0, from - 12), from).trim();
  const post2 = all.slice(to, to + 12).trim();
  post({
    kind: 'select',
    text: text.slice(0, 2000),
    ...(id !== undefined ? { block: id } : {}),
    ...(version !== undefined && Number.isFinite(version) ? { version } : {}),
    ...(pre !== '' ? { before: pre } : {}),
    ...(post2 !== '' ? { after: post2 } : {}),
  });
});
// 电脑上松开鼠标算选完；手机上长按选字不出 mouseup，靠选区没了时收
document.addEventListener('mouseup', () => post({ kind: 'select-end' }));

// ───────────── 收界面的话、起步 ─────────────

let drawQueued = false;
function queueRender(): void {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    void Promise.all(render());
  });
}

window.addEventListener('message', (e) => {
  if (e.source !== window.parent) return;
  const m = pageFrameIn(e.data);
  if (m === undefined) return;
  switch (m.kind) {
    case 'tree':
      editable = m.editable;
      void applyTree(m.view, m.lines);
      break;
    case 'marks':
      marks = m.marks;
      gone = m.gone;
      void Promise.all(render());
      setMarks();
      break;
    case 'draft':
      drafts = m.drafts;
      running = m.running;
      queueRender();
      break;
    case 'reveal':
      reveal(m.id, m.text);
      break;
    case 'restore-scroll':
      pendingScroll = { y: m.y };
      if (view !== undefined && seenLearner !== undefined) settleScroll();
      break;
    case 'theme':
      setTheme(m.dark);
      setTextSize(m.size);
      break;
    case 'live':
      live = m.live;
      break;
  }
});

document.addEventListener('DOMContentLoaded', () => {
  injectBaseCss();
  rootEl();
  // 内容陆续加载、回答陆续长出来：垫底的空白跟着重算
  let fitQueued = false;
  new ResizeObserver(() => {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      fitTail();
      updateJump();
    });
  }).observe(document.body);
  window.addEventListener('resize', fitTail);
  post({ kind: 'ready' });
  // 整页重载是某次改动引起的：滚回原处，等一会儿收齐报错再交回
  if (window.name.startsWith(RELOAD_KEY)) {
    let saved: { lines?: unknown; y?: unknown } = {};
    try {
      saved = JSON.parse(window.name.slice(RELOAD_KEY.length)) as typeof saved;
    } catch (e) {
      reportError(`重载前记下的位置读不出来：${e instanceof Error ? e.message : String(e)}`);
    }
    window.name = '';
    if (typeof saved.y === 'number') pendingScroll = { y: saved.y };
    if (Array.isArray(saved.lines)) {
      const lines = saved.lines.filter((x): x is number => typeof x === 'number');
      const errors: string[] = [];
      collecting = errors;
      setTimeout(() => {
        collecting = undefined;
        for (const line of lines) post({ kind: 'applied', line, errors });
      }, SETTLE_MS * 2);
    }
  }
});
