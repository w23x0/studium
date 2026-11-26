// 文字大小（照 T3 Code 手机 App 的外观页）：只存在这台浏览器里（localStorage）。改的是 <html> 的字号，
// 界面上按 rem 定的字和间距一起按比例变；学习页的页面小窗另收一份（env-page 递过去）。
// 标准大小手机上是 18（他嫌 16 太小，照 T3 Code / Claude 手机 App 的字号），宽屏是 16；没调过就跟着屏幕走。
import { useCallback, useSyncExternalStore } from 'react';
import { isNarrow } from './layout.ts';

const KEY = 'studium-text-size';
export const TEXT_SIZES = { min: 14, max: 22 } as const;
const BROWSER_DEFAULT = 16;

/** 这块屏幕的标准字号（px）。 */
export function normalTextSize(): number {
  return isNarrow() ? 18 : 16;
}
const listeners = new Set<() => void>();

function clamp(n: number): number {
  return Math.min(TEXT_SIZES.max, Math.max(TEXT_SIZES.min, Math.round(n)));
}

function stored(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? clamp(v) : normalTextSize();
  } catch (e) {
    // 存储用不了（隐私模式等）就用标准字号
    console.warn('读不到文字大小：', e);
    return normalTextSize();
  }
}

function apply(): void {
  const px = stored();
  const s = document.documentElement.style;
  if (px === BROWSER_DEFAULT) s.removeProperty('font-size');
  else s.fontSize = `${String(px)}px`;
  for (const fn of listeners) fn();
}

/** 页面一打开就照存的字号标好；别的标签页改了、手机横竖屏换了宽窄跟着变。 */
export function initTextSize(): void {
  apply();
  window.matchMedia('(max-width: 767px)').addEventListener('change', apply);
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) apply();
  });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 现在的字号（px）和改它的函数。 */
export function useTextSize(): [number, (px: number) => void] {
  const size = useSyncExternalStore(subscribe, stored);
  const set = useCallback((px: number) => {
    const v = clamp(px);
    if (v === normalTextSize()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(v));
    apply();
  }, []);
  return [size, set];
}
