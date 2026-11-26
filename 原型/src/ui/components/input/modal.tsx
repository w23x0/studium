// 简单的浮层：盖住整页，点背景或按 Esc 关上。样子照 T3 Code 的对话框（玻璃面、模糊背景）。
import { XIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { W } from '@/wording';

export function Modal(props: {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  label: string;
}) {
  const { onClose } = props;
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
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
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
        )}
      >
        <button
          type="button"
          aria-label={W.close}
          className="text-muted-foreground hover:text-foreground hover:bg-accent absolute end-2 top-2 flex size-7 items-center justify-center rounded-md"
          onClick={onClose}
        >
          <XIcon className="size-4" />
        </button>
        {props.children}
      </div>
    </div>,
    document.body,
  );
}
