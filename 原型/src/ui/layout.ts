// 版式的共用状态：窄屏（< 768px）是手机版（底部标签栏 + 一层层推进的页面，界面说明 §4）；宽屏时左栏可以收起（§1.5）。
import { createContext, useContext, useSyncExternalStore } from 'react';

const NARROW = '(max-width: 767px)';

function subscribe(fn: () => void): () => void {
  const m = window.matchMedia(NARROW);
  m.addEventListener('change', fn);
  return () => m.removeEventListener('change', fn);
}

/** 现在是不是窄屏（不在 React 里时用）。 */
export function isNarrow(): boolean {
  return window.matchMedia(NARROW).matches;
}

/** 现在是不是窄屏。 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches);
}

export interface Layout {
  narrow: boolean;
  /** 左栏现在看得见没有（窄屏时 = 抽屉开着）。 */
  sidebarVisible: boolean;
  /** 打开左栏：宽屏展开收起的左栏；手机版没有左栏，回对话列表。 */
  openNav: () => void;
  /** 手机版标题栏的返回：回上一层（对话 → 列表，资料 / 项目说明 → 项目对话）；不给 = 这一页是标签页本身。 */
  back?: (() => void) | undefined;
}

export const LayoutContext = createContext<Layout>({
  narrow: false,
  sidebarVisible: true,
  openNav: () => undefined,
});

export function useLayout(): Layout {
  return useContext(LayoutContext);
}
