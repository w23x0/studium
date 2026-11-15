import { useLayoutEffect, useState, type RefObject } from 'react';
import { useLayout } from '../layout.ts';

/** 手机键盘有时只缩小 visualViewport；把学习页留在实际可见区域内，不重建页面小窗。 */
export function useLearningViewport(root: RefObject<HTMLDivElement | null>): boolean {
  const { narrow } = useLayout();
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const element = root.current;
    if (!narrow || element === null) return;
    const viewport = window.visualViewport;
    const update = () => {
      // 双指缩放保持原布局，让浏览器正常放大和移动页面。
      if (viewport !== null && Math.abs(viewport.scale - 1) > 0.01) return;
      const offset = viewport?.offsetTop ?? 0;
      const height = viewport?.height ?? window.innerHeight;
      const previousTop = Number.parseFloat(element.style.top) || 0;
      const normalTop = element.getBoundingClientRect().top - previousTop;
      const top = Math.max(normalTop, offset);
      const available = Math.max(0, height - (top - offset));
      element.style.position = 'relative';
      element.style.top = `${top - normalTop}px`;
      element.style.height = `${available}px`;
      const active = document.activeElement;
      const composing =
        active instanceof HTMLElement &&
        element.contains(active) &&
        active.closest('[data-composer-main]') !== null;
      // 删除正在聚焦的附件按钮或打开系统选图器时，焦点会暂时回 body；别让工具栏在键盘上方跳动。
      setCompact(
        (current) =>
          available < 600 &&
          (composing || (current && (active === document.body || active === null))),
      );
    };
    update();
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    return () => {
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      element.style.removeProperty('position');
      element.style.removeProperty('top');
      element.style.removeProperty('height');
    };
  }, [narrow, root]);
  return narrow && compact;
}
