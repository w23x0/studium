// 文字大小（照 T3 Code 手机 App 的外观页）：只存在这台浏览器里（localStorage）。改的是 <html> 的字号，
// 界面上按 rem 定的字和间距一起按比例变；学习页的页面小窗另收一份（env-page 递过去）。
import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'studium-text-size';
export const TEXT_SIZES = { min: 13, max: 20, normal: 16 } as const;
const listeners = new Set<() => void>();

function clamp(n: number): number {
  return Math.min(TEXT_SIZES.max, Math.max(TEXT_SIZES.min, Math.round(n)));
}

function stored(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? clamp(v) : TEXT_SIZES.normal;
  } catch (e) {
    // 存储用不了（隐私模式等）就用标准字号
    console.warn('读不到文字大小：', e);
    return TEXT_SIZES.normal;
  }
}

function apply(): void {
  const px = stored();
  const s = document.documentElement.style;
  if (px === TEXT_SIZES.normal) s.removeProperty('font-size');
  else s.fontSize = `${String(px)}px`;
  for (const fn of listeners) fn();
}

/** 页面一打开就照存的字号标好；别的标签页改了跟着变。 */
export function initTextSize(): void {
  apply();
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
    if (v === TEXT_SIZES.normal) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(v));
    apply();
  }, []);
  return [size, set];
}
