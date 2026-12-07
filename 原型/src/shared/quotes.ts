// 选中文字引用格式与现行单栏学习讨论串判断。
import type { MessageQuote, SessionOpened } from './records.ts';

/** 2026-12-07 起新开的通用单栏学习讨论串（`page === 'linear'`）。 */
export function isLinearLoop(page: SessionOpened['page']): boolean {
  return page === 'linear';
}

/** 学习者选中上文几处发话时，拼在输入前面的简洁引用前缀。 */
export function quotesPrefix(quotes: readonly MessageQuote[]): string {
  if (quotes.length === 0) return '';
  const items = quotes.flatMap((q) => {
    const text = q.text?.trim();
    if (text !== undefined && text !== '') {
      const loc = q.line !== undefined ? `L${String(q.line)}` : (q.block ?? '上文');
      return [`「${loc}：${text}」`];
    }
    if (q.component !== undefined && q.component.trim() !== '') {
      return [`「组件 ${q.component.trim()}」`];
    }
    return [];
  });
  return items.length > 0 ? `（针对选中内容 ${items.join('；')}）\n` : '';
}
