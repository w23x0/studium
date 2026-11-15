// 当前学习页的静态正文。只沿 index.html、页面上的表和明确的 include 读取；不执行模型脚本，不把源码当正文。
import { parseHTML } from 'linkedom';
import katex from 'katex';
import postcss, { type AtRule, type Document, type Root, type Rule } from 'postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { parseCitations } from '../../shared/citation.ts';
import {
  checkPagePath,
  flowSections,
  flowShape,
  PAGE_ENTRY,
  pageExt,
  pageFiles,
  pageFlow,
} from '../../shared/page-env.ts';
import type { NumberedRecord } from '../../shared/records.ts';
import { prepareMath } from '../../shared/math.ts';
import type { PageStore } from './store.ts';

export interface PageSearchText {
  path: string;
  line: number;
  at: string;
  text: string;
}

const OMIT = new Set([
  'head',
  'script',
  'style',
  'template',
  'noscript',
  'canvas',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'source',
  'defs',
  'title',
  'desc',
  'annotation',
]);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'aside',
  'header',
  'footer',
  'li',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'tr',
  'td',
  'th',
  'details',
  'summary',
]);
const CACHE = new WeakMap<
  PageStore,
  Map<string, { key: string; text: Promise<PageSearchText[]> }>
>();

/** 与搜索、打开后定位共用的空白约定。正文里的代码示例保留，HTML/JS/CSS 文件源码不进入结果。 */
export function normalizePageText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function currentPageText(
  store: PageStore,
  session: string,
  records: NumberedRecord[],
): Promise<PageSearchText[]> {
  const opened = records[0]?.record;
  if (opened?.type !== 'session_opened' || opened.page !== 'env') return Promise.resolve([]);
  const openedAt = opened.at;
  const files = pageFiles(records);
  const flow = pageFlow(records);
  const key = JSON.stringify([[...files], flow.items]);
  let cache = CACHE.get(store);
  if (cache === undefined) {
    cache = new Map();
    CACHE.set(store, cache);
  }
  const had = cache.get(session);
  if (had?.key === key) return had.text;
  const text = collect().catch((error: unknown) => {
    // 读取失败不能留成永久的空结果；下次查询重新读当前页面。
    if (cache.get(session)?.key === key) cache.delete(session);
    throw error;
  });
  if (cache.size >= 100) cache.delete(cache.keys().next().value ?? '');
  cache.set(session, { key, text });
  return text;

  async function collect(): Promise<PageSearchText[]> {
    const byLine = new Map(records.map(({ line, record }) => [line, record.at]));
    const texts = new Map<string, Promise<string | undefined>>();
    const read = (path: string): Promise<string | undefined> => {
      let value = texts.get(path);
      if (value === undefined) {
        const file = files.get(path);
        value =
          file === undefined
            ? Promise.resolve(undefined)
            : store.file(session, file.hash).then((b) => b.toString('utf8'));
        texts.set(path, value);
      }
      return value;
    };
    const entry = await read(PAGE_ENTRY);
    if (entry === undefined) return [];
    const html = /<html[\s>]/i.test(entry)
      ? entry
      : `<html><head></head><body>${entry}</body></html>`;
    const { document } = parseHTML(html);
    const source = new WeakMap<Element, { path: string; line: number }>();
    source.set(document.body, { path: PAGE_ENTRY, line: files.get(PAGE_ENTRY)?.line ?? 1 });

    const fill = async (root: Element, chain: Set<string>, includeRoot = false): Promise<void> => {
      for (const el of [
        ...(includeRoot ? [root] : []),
        ...root.querySelectorAll('studium-md, studium-include'),
      ]) {
        if (!root.contains(el) || el.closest('template, script, style') !== null) continue;
        const path = reference(el.getAttribute('src'));
        if (path === undefined || chain.has(path)) {
          el.replaceChildren();
          continue;
        }
        const ext = pageExt(path);
        const markdown = el.localName === 'studium-md';
        // 脚本、数据、样式不能通过错误的 include 变成可搜索正文。
        if ((markdown && ext !== '.md') || (!markdown && ext !== '.html' && ext !== '.svg')) {
          el.replaceChildren();
          continue;
        }
        const raw = await read(path);
        el.innerHTML = raw === undefined ? '' : markdown ? markdownHtml(raw) : raw;
        source.set(el, { path, line: files.get(path)?.line ?? 1 });
        if (!markdown) await fill(el, new Set([...chain, path]));
      }
    };
    await fill(document.body, new Set([PAGE_ENTRY]));
    let hosts = [...document.querySelectorAll('studium-flow')];
    if (hosts.length === 0) {
      const host = document.createElement('studium-flow');
      (document.querySelector('main') ?? document.body).append(host);
      hosts = [host];
    }
    const sections = flowSections(
      hosts.map((h) => h.getAttribute('from')?.trim() || null),
      flow.items.map((it) => it.name),
    );
    const items = new Map(flow.items.map((it) => [it.name, it]));
    for (const [index, host] of hosts.entries()) {
      for (const name of sections[index] ?? []) {
        const item = items.get(name);
        if (item === undefined) continue;
        const shape = item.kind === 'file' ? flowShape(item.path) : 'md';
        const fromFile = item.kind === 'file' || (item.kind === 'say' && item.file);
        const el = document.createElement(
          fromFile
            ? shape === 'include'
              ? 'studium-include'
              : shape === 'img'
                ? 'img'
                : 'studium-md'
            : 'div',
        );
        host.append(el);
        el.setAttribute('data-flow-name', item.name);
        if (item.kind === 'learner' || (item.kind === 'say' && !item.file)) {
          el.className = item.kind === 'learner' ? 'studium-said' : 'studium-say';
          if (item.kind === 'learner')
            el.textContent = [...(item.quotes ?? []), item.text].join(' ');
          else el.innerHTML = markdownHtml(item.text);
          source.set(el, { path: item.name, line: item.line });
        } else {
          if (shape !== 'md' && shape !== 'include') continue;
          el.setAttribute('src', item.path);
          if (item.kind === 'say') el.className = 'studium-say';
          await fill(el, new Set([PAGE_ENTRY]), true);
        }
      }
    }
    // KaTeX 的两套输出只保留实际公式文字；不把隐藏的 TeX annotation、重复辅助文本搜出来。
    for (const math of document.querySelectorAll('.katex')) {
      math.textContent = math.querySelector('.katex-html')?.textContent ?? '';
    }
    const sheets: string[] = [];
    for (const el of document.querySelectorAll('style, link[rel="stylesheet"]')) {
      if (el.localName === 'style') sheets.push(el.textContent);
      else {
        const path = reference(el.getAttribute('href'));
        if (path !== undefined && pageExt(path) === '.css') sheets.push((await read(path)) ?? '');
      }
    }
    const hidden = hiddenElements(document.documentElement, sheets);
    const parts = new Map<string, { line: number; parts: string[] }>();
    const walk = (node: Node, owner: { path: string; line: number }): void => {
      if (node.nodeType === 3) {
        const row = parts.get(owner.path) ?? { line: owner.line, parts: [] };
        const text = node.textContent ?? '';
        row.parts.push(
          node.parentElement?.closest('pre, code, textarea') ? text : readableMath(text),
        );
        parts.set(owner.path, row);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (OMIT.has(el.localName) || hidden.has(el)) return;
      const next = source.get(el) ?? owner;
      const boundary = () => parts.get(next.path)?.parts.push(' ');
      if (BLOCK.has(el.localName)) boundary();
      for (const child of el.childNodes) walk(child, next);
      if (BLOCK.has(el.localName)) boundary();
    };
    if (!hidden.has(document.documentElement))
      walk(document.body, { path: PAGE_ENTRY, line: files.get(PAGE_ENTRY)?.line ?? 1 });
    return [...parts].flatMap(([path, row]) => {
      const text = normalizePageText(row.parts.join(''));
      return text === ''
        ? []
        : [{ path, line: row.line, at: byLine.get(row.line) ?? openedAt, text }];
    });
  }
}

function reference(raw: string | null): string | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  let url: URL;
  try {
    url = new URL(raw, 'https://studium.invalid/page/');
  } catch {
    return undefined;
  }
  if (url.origin !== 'https://studium.invalid' || !url.pathname.startsWith('/page/'))
    return undefined;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice('/page/'.length));
  } catch {
    return undefined;
  }
  return typeof checkPagePath(path) === 'string' ? path : undefined;
}

function markdownHtml(raw: string): string {
  let last = 0;
  let text = '';
  for (const cite of parseCitations(raw)) {
    text += `${raw.slice(last, cite.start)}${cite.material} · ${cite.file}`;
    last = cite.end;
  }
  text += raw.slice(last);
  return renderToStaticMarkup(
    createElement(Markdown, {
      skipHtml: true,
      remarkPlugins: [remarkGfm, remarkMath, remarkCjkFriendly],
      rehypePlugins: [rehypeKatex],
      children: prepareMath(text, false),
    }),
  );
}

/** HTML 和学习者原话里的公式也由底座渲染；片段显示公式文字，不显示 TeX 源码。 */
function readableMath(raw: string): string {
  return prepareMath(raw, false).replace(
    /(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$|(?<!\\)\$([^\n$]+?)(?<!\\)\$/g,
    (_match, display: string | undefined, inline: string | undefined) => {
      const html = katex.renderToString(display ?? inline ?? '', {
        displayMode: display !== undefined,
        throwOnError: false,
      });
      return parseHTML(html).document.querySelector('.katex-html')?.textContent ?? '';
    },
  );
}

/** 静态隐藏规则采取保守范围：任一匹配规则隐藏的元素不进入索引，包括响应式隐藏；不执行 CSS/脚本。 */
function hiddenElements(root: Element, sheets: string[]): Set<Element> {
  const hidden = new Set<Element>(
    root.querySelectorAll('[hidden], [aria-hidden="true"], input[type="hidden"]'),
  );
  const hides = (property: string, value: string) =>
    (property === 'display' && value === 'none') ||
    (property === 'visibility' && (value === 'hidden' || value === 'collapse')) ||
    (property === 'content-visibility' && value === 'hidden') ||
    (property === 'opacity' && /^0(?:\.0+)?$/.test(value));
  const apply = (css: string, element?: Element) => {
    let sheet;
    try {
      sheet = postcss.parse(css);
    } catch {
      // 浏览器会局部忽略坏样式；索引无法判断其可见性时不猜，整份受影响内容不参与。
      hidden.add(element ?? root);
      return;
    }
    sheet.walkDecls((d) => {
      for (
        let parent: AtRule | Rule | Root | Document | undefined = d.parent;
        parent !== undefined;
        parent = parent.parent
      ) {
        if (parent.type === 'atrule' && /keyframes$/i.test(parent.name)) return;
      }
      if (!hides(d.prop.toLowerCase(), d.value.trim().toLowerCase())) return;
      if (element !== undefined) {
        hidden.add(element);
        return;
      }
      const rule = d.parent;
      if (rule?.type !== 'rule') return;
      try {
        for (const el of root.querySelectorAll(rule.selector)) hidden.add(el);
        if (root.matches(rule.selector)) hidden.add(root);
      } catch {
        // 不能静态判断的隐藏选择器宁可少列结果，也不暴露可能收起的内容。
        hidden.add(root);
      }
    });
  };
  for (const css of sheets) apply(css);
  for (const el of root.querySelectorAll('[style]'))
    apply(`x{${el.getAttribute('style') ?? ''}}`, el);
  return hidden;
}
