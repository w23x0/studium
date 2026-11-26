// 版式的共用状态：窄屏（< 768px）时左栏变抽屉、右侧面板盖满全屏；宽屏时左栏可以收起（界面说明 §1.5）。
import { createContext, useContext, useSyncExternalStore } from 'react';

const NARROW = '(max-width: 767px)';

function subscribe(fn: () => void): () => void {
  const m = window.matchMedia(NARROW);
  m.addEventListener('change', fn);
  return () => m.removeEventListener('change', fn);
}

/** 现在是不是窄屏。 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches);
}

export interface Layout {
  narrow: boolean;
  /** 左栏现在看得见没有（窄屏时 = 抽屉开着）。 */
  sidebarVisible: boolean;
  /** 打开左栏：窄屏开抽屉，宽屏展开收起的左栏。 */
  openNav: () => void;
}

export const LayoutContext = createContext<Layout>({
  narrow: false,
  sidebarVisible: true,
  openNav: () => undefined,
});

export function useLayout(): Layout {
  return useContext(LayoutContext);
}
