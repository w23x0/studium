// 简单的浮层：盖住整页，点背景或按 Esc 关上。样子照 T3 Code 的对话框（玻璃面、模糊背景）；
// 手机上换成从底部升起的面板（照 T3 Code 手机 App 的 sheet：顶上一条小横杠，右上角圆形关闭）。
import { XIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { W } from '@/wording';
import { useNarrow } from '@/layout';

export function Modal(props: {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  label: string;
}) {
  const { onClose } = props;
  const narrow = useNarrow();
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    const box = dialog.current;
    if (!box) return;
    const controls = () =>
      [
        ...box.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
        ),
      ].filter((el) => el.getClientRects().length > 0);
    if (!box.contains(document.activeElement)) (controls()[0] ?? box).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      }
      if (e.key !== 'Tab') return;
      const list = controls();
      const first = list[0];
      const last = list.at(-1);
      if (!first || !last) {
        e.preventDefault();
        box.focus();
        return;
      }
      if (
        e.shiftKey &&
        (document.activeElement === first || !box.contains(document.activeElement))
      ) {
        e.preventDefault();
        last.focus();
      } else if (
        !e.shiftKey &&
        (document.activeElement === last || !box.contains(document.activeElement))
      ) {
        e.preventDefault();
        first.focus();
      }
    };
    box.addEventListener('keydown', onKey);
    return () => {
      box.removeEventListener('keydown', onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={props.label}
      className={cn(
        'dialog-backdrop fixed inset-0 z-50 flex',
        narrow
          ? 'items-end justify-center pt-[calc(var(--safe-top)+2.5rem)]'
          : 'items-center justify-center p-4',
      )}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className={cn(
          'dialog-glass relative max-h-full overflow-auto rounded-2xl border p-4',
          props.className,
          narrow &&
            'animate-in slide-in-from-bottom bg-popover w-full max-w-full rounded-t-[1.75rem] rounded-b-none border-x-0 border-b-0 pt-7 pb-[calc(max(var(--safe-bottom),0.75rem)+0.75rem)] duration-300 ease-(--ease-drawer)',
        )}
      >
        {narrow && (
          <span
            aria-hidden="true"
            className="bg-foreground/15 absolute start-1/2 top-2 h-1 w-10 -translate-x-1/2 rounded-full"
          />
        )}
        <button
          type="button"
          aria-label={W.close}
          className={cn(
            'text-muted-foreground hover:text-foreground hover:bg-accent absolute flex items-center justify-center',
            narrow
              ? 'm-float text-foreground end-3 top-3 z-10 size-10 rounded-full'
              : 'end-2 top-2 size-7 rounded-md',
          )}
          onClick={onClose}
        >
          <XIcon className={narrow ? 'size-5' : 'size-4'} />
        </button>
        {props.children}
      </div>
    </div>,
    document.body,
  );
}
