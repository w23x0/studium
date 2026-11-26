// 学习者的一句话（学习页对话栏与旧学习的竖流共用）：选中哪几处说的、在页面 / 组件上的操作、整理过的样子（W17，默认收着）、
// 停下后改刚发的那句（W12 §4.4）。
import { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, PencilIcon } from 'lucide-react';
import { MathPreview } from '@/components/input/math-preview';
import type { MessageQuote } from '../../../shared/records.ts';
import { pageLabel } from '../../../shared/page-env.ts';
import { WP } from '../../wording-page.ts';
import { WT } from '../../wording-tools.ts';

export function LearnerBubble(props: {
  text: string;
  quotes?: MessageQuote[];
  /** 在页面 / 组件上的操作（谁发的）。 */
  op?: string;
  tidied?: string;
  /** 能改（停下后、最后一句）。 */
  editable: boolean;
  onEdit?: (text: string) => Promise<unknown>;
  onError: (e: unknown) => void;
}) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  if (editing !== undefined) {
    return (
      <div className="ms-auto flex w-full max-w-[90%] flex-col gap-1.5" data-testid="edit-last">
        <textarea
          value={editing}
          rows={Math.min(8, Math.max(2, editing.split('\n').length))}
          className="bg-card focus:border-foreground/30 w-full rounded-xl border px-3 py-2 outline-none"
          onChange={(e) => setEditing(e.target.value)}
        />
        <div className="flex justify-end gap-2 text-xs">
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setEditing(undefined)}
          >
            {WT.editCancel}
          </button>
          <button
            type="button"
            className="text-primary disabled:opacity-50"
            disabled={editing.trim() === ''}
            onClick={() => {
              props
                .onEdit?.(editing)
                .then(() => setEditing(undefined))
                .catch(props.onError);
            }}
          >
            {WT.editSave}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="ms-auto flex max-w-[90%] flex-col items-end gap-1">
      <div className="bg-muted flex flex-col gap-1 rounded-2xl px-4 py-2.5">
        {props.op !== undefined && (
          <span className="text-muted-foreground text-xs">{WP.onComponent(props.op)}</span>
        )}
        {(props.quotes ?? []).map((q, i) => (
          <span key={i} className="text-muted-foreground border-s-2 ps-2 text-xs">
            {q.component !== undefined
              ? WP.componentName(q.component)
              : `${q.block !== undefined ? `${q.block}：` : q.file !== undefined ? `${pageLabel(q.file)}：` : ''}${WP.quotedLine(short(q.text ?? ''))}`}
          </span>
        ))}
        <MathPreview text={props.text} />
      </div>
      {props.tidied !== undefined && <Tidied text={props.tidied} />}
      {props.editable && (
        <button
          type="button"
          data-testid="edit-last-open"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
          onClick={() => setEditing(props.text)}
        >
          <PencilIcon className="size-3" />
          {WT.edit}
        </button>
      )}
    </div>
  );
}

/** 学习者那句话下面：学习对话整理过的样子（W17），默认收着，点开看。 */
function Tidied(props: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex w-full flex-col items-end gap-1" data-testid="learner-tidied">
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
        {open ? WP.tidiedHide : WP.tidiedShow}
      </button>
      {open && (
        <div className="text-muted-foreground border-s-2 ps-3 text-sm">
          <MathPreview text={props.text} />
        </div>
      )}
    </div>
  );
}

export function short(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 40)}……${t.slice(-12)}` : t;
}
