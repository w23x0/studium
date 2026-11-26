// 触屏长按（照 T3 Code 手机 App 列表行：长按出菜单）：按住约半秒不动就调 onLongPress，之后那一下点击不算。
// 鼠标右键（与安卓长按发出的 contextmenu）也走同一个口子。
import { useRef, type PointerEvent, type MouseEvent, type TouchEvent } from 'react';

const HOLD_MS = 450;
const SLOP = 8;

export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const fired = useRef(false);
  const clear = () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    start.current = undefined;
  };
  return {
    onPointerDown: (e: PointerEvent) => {
      fired.current = false;
      if (e.pointerType === 'mouse') return;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        timer.current = undefined;
        // iOS Safari 没有震动接口
        if ('vibrate' in navigator) navigator.vibrate(8);
        onLongPress();
      }, HOLD_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      const s = start.current;
      if (s !== undefined && Math.hypot(e.clientX - s.x, e.clientY - s.y) > SLOP) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    // 松手后浏览器还会补一下点击：长按过就拦下，免得它当成点在菜单外面、把刚弹出的菜单关掉
    onTouchEnd: (e: TouchEvent) => {
      if (fired.current) e.preventDefault();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      if (!fired.current) onLongPress();
    },
    /** 点击时先问一下：刚才是不是长按（是就不当点击）。 */
    wasLongPress: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}
