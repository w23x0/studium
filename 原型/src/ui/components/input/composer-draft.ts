// 草稿只存文字与引用数据，恢复时创建文本节点和引用块；不保存或执行 HTML。
import type { MessageQuote } from '../../../shared/records.ts';

export type DraftPart = { type: 'text'; text: string } | { type: 'quote'; quote: MessageQuote };

const PREFIX = 'studium-draft:v1:';
const memory = new Map<string, DraftPart[]>();
const listeners = new Map<string, Set<(parts: DraftPart[], by?: symbol) => void>>();

export function loadDraft(key: string): DraftPart[] {
  if (memory.has(key)) return memory.get(key) ?? [];
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    const parts = parseDraft(value);
    memory.set(key, parts);
    return parts;
  } catch {
    // 存储被禁用或旧草稿损坏时仍能输入；本页内由 memory 保住切页的草稿。
    return [];
  }
}

export function saveDraft(key: string, parts: DraftPart[], by?: symbol): void {
  memory.set(key, parts);
  try {
    if (parts.length === 0) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(parts));
  } catch {
    // 隐私设置、空间不足等不阻断输入；当前页面内的草稿仍在 memory。
  }
  for (const listener of listeners.get(key) ?? []) listener(parts, by);
}

export function clearSentDraft(key: string, sent: string): void {
  // 发出后切到别处、又回来写了新字：旧请求不能清掉新草稿。
  if (JSON.stringify(loadDraft(key)) === sent) saveDraft(key, []);
}

export function subscribeDraft(
  key: string,
  listener: (parts: DraftPart[], by?: symbol) => void,
): () => void {
  const group = listeners.get(key) ?? new Set();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (group.size === 0) listeners.delete(key);
  };
}

function parseDraft(value: unknown): DraftPart[] {
  if (!Array.isArray(value)) return [];
  const parts: DraftPart[] = [];
  for (const item of value as unknown[]) {
    if (item === null || typeof item !== 'object') continue;
    const part = item as Record<string, unknown>;
    if (part.type === 'text' && typeof part.text === 'string') {
      parts.push({ type: 'text', text: part.text });
    } else if (part.type === 'quote' && part.quote !== null && typeof part.quote === 'object') {
      const raw = part.quote as Record<string, unknown>;
      const quote: MessageQuote = {};
      for (const key of ['file', 'block', 'text', 'component', 'before', 'after'] as const) {
        if (typeof raw[key] === 'string') quote[key] = raw[key];
      }
      if (typeof raw.line === 'number' && Number.isInteger(raw.line) && raw.line > 0)
        quote.line = raw.line;
      if (typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version > 0)
        quote.version = raw.version;
      if (quote.text !== undefined || quote.component !== undefined)
        parts.push({ type: 'quote', quote });
    }
  }
  return parts;
}

/** 按出现位置读回文字与引用，保留换行、空格和引用所在位置。 */
export function readDraft(el: HTMLElement, known: ReadonlyMap<string, MessageQuote>): DraftPart[] {
  const parts: DraftPart[] = [];
  const append = (text: string) => {
    if (text === '') return;
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };
  const newline = () => {
    const last = parts.at(-1);
    if (last !== undefined && (last.type !== 'text' || !last.text.endsWith('\n'))) append('\n');
  };
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) append(child.textContent ?? '');
      else if (child instanceof HTMLElement) {
        const key = child.dataset.quote;
        if (key !== undefined) {
          const quote = known.get(key);
          if (quote !== undefined) parts.push({ type: 'quote', quote });
        } else if (child.tagName === 'BR') append('\n');
        else {
          const block = ['DIV', 'P', 'LI'].includes(child.tagName);
          if (block) newline();
          walk(child);
          if (block && child.nextSibling !== null) newline();
        }
      }
    }
  };
  walk(el);
  return parts;
}

export function draftMessage(parts: DraftPart[]): {
  text: string;
  typed: string;
  quotes: MessageQuote[];
} {
  let text = '';
  let typed = '';
  const quotes: MessageQuote[] = [];
  for (const part of parts) {
    if (part.type === 'text') {
      text += part.text;
      typed += part.text;
    } else {
      const q = part.quote;
      quotes.push(q);
      if (typed.trim() !== '')
        text +=
          q.component !== undefined
            ? `组件「${q.component}」`
            : `「${shortQuote(q.text ?? '', 12)}」`;
    }
  }
  return { text: text.trim(), typed: typed.trim(), quotes };
}

export function restoreDraft(
  el: HTMLElement,
  parts: DraftPart[],
  known: Map<string, MessageQuote>,
): number {
  known.clear();
  let next = 0;
  const nodes = parts.map((part) => {
    if (part.type === 'text') return document.createTextNode(part.text);
    const key = String(next++);
    known.set(key, part.quote);
    return quoteChip(key, part.quote);
  });
  el.replaceChildren(...nodes);
  return next;
}

export function quoteChip(key: string, q: MessageQuote): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.quote = key;
  chip.dataset.testid = 'learn-quote';
  chip.title = q.component !== undefined ? `组件「${q.component}」` : (q.text ?? '');
  chip.className =
    'bg-muted text-muted-foreground mx-0.5 inline-flex max-w-64 items-center gap-1 rounded-md px-1.5 align-text-bottom text-xs leading-5 select-none';
  const label = document.createElement('span');
  label.className = 'truncate';
  label.textContent =
    q.component !== undefined ? `组件「${q.component}」` : `❝ ${shortQuote(q.text ?? '', 24)}`;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.dataset.quoteRemove = '';
  remove.setAttribute('aria-label', '取消引用');
  remove.className = 'hover:text-foreground shrink-0 cursor-pointer';
  remove.textContent = '×';
  chip.append(label, remove);
  return chip;
}

function shortQuote(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function sameQuote(a: MessageQuote, b: MessageQuote): boolean {
  return (
    a.component === b.component &&
    a.file === b.file &&
    a.block === b.block &&
    a.version === b.version &&
    a.line === b.line &&
    a.text === b.text &&
    a.before === b.before &&
    a.after === b.after
  );
}
