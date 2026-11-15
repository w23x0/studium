// 搜索定位只突出显示文字，不改变选区（选区会被当作学习者引用送回输入框）。
const EXCLUDE =
  'script, style, template, noscript, canvas, iframe, object, .studium-del, .studium-del-fold, .katex-mathml, [hidden], [data-studium="search-status"]';
const BLOCK =
  'p, div, section, article, li, blockquote, pre, h1, h2, h3, h4, h5, h6, td, th, details, summary';

export function findSearchRange(host: Element, query: string): Range | undefined {
  const needle = query.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  if (needle === '') return undefined;
  const positions: { node: Text; offset: number }[] = [];
  const chunks: string[] = [];
  let space = false;
  let block: Element | null = null;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text;
    const el = text.parentElement;
    if (el === null || el.closest(EXCLUDE) !== null) continue;
    // include 里的另一个文件有自己的搜索命中；入口文件也不借用 flow 的文字。
    const owner = el.closest('[data-studium-src], [data-flow-name]');
    if (owner !== null && owner !== host && host.contains(owner)) continue;
    if (el.getClientRects().length === 0 && el.closest('details:not([open])') === null) continue;
    let hidden = false;
    for (let parent: Element | null = el; parent !== null; parent = parent.parentElement) {
      const inherited = getComputedStyle(parent);
      if (inherited.display === 'none' || inherited.opacity === '0') {
        hidden = true;
        break;
      }
    }
    if (hidden) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') continue;
    const nextBlock = el.closest(BLOCK);
    if (block !== nextBlock && chunks.length > 0 && !space) {
      chunks.push(' ');
      positions.push({ node: text, offset: 0 });
      space = true;
    }
    block = nextBlock;
    for (let offset = 0; offset < text.data.length; offset++) {
      const char = text.data[offset] ?? '';
      const whitespace = /\s/.test(char);
      if (whitespace && (space || chunks.length === 0)) continue;
      chunks.push(whitespace ? ' ' : char);
      positions.push({ node: text, offset });
      space = whitespace;
    }
  }
  const at = chunks.join('').toLocaleLowerCase().indexOf(needle);
  const first = positions[at];
  const last = positions[at + needle.length - 1];
  if (at < 0 || first === undefined || last === undefined) return undefined;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

export function highlightSearch(range: Range): void {
  const highlights = (CSS as { highlights?: HighlightRegistry }).highlights;
  if (typeof Highlight !== 'undefined' && highlights !== undefined) {
    highlights.set('studium-search', new Highlight(range));
  }
  const el = range.startContainer.parentElement;
  el?.scrollIntoView({ block: 'center' });
  const rect = range.getBoundingClientRect();
  window.scrollBy({ top: rect.top - window.innerHeight / 2, behavior: 'instant' });
}
