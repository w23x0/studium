// 单栏讨论串中的过程折叠条：进行中自动展开跟随，完成后折成一行摘要，点开回看思考概要与沙盒步骤。
import { useEffect, useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { processSummary, type ProcessGroup, type ProcessItem } from '../../process-model.ts';
import { W } from '../../wording.ts';

export function ProcessFold(props: { group: ProcessGroup; live: boolean; thinking: string }) {
  const { group, live, thinking } = props;
  const [choice, setChoice] = useState<boolean | undefined>(undefined);
  const open = choice ?? live;
  const box = useRef<HTMLDivElement>(null);
  const size = group.items.length + thinking.length;
  useEffect(() => {
    if (live && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [live, size]);
  const s = processSummary(group);
  return (
    <div className="mb-1.5 flex flex-col gap-1.5 text-sm" data-testid="process-fold">
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-xs"
        onClick={() => setChoice(!open)}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        {W.process.head(live, s.ms, s.thoughts, s.steps)}
      </button>
      {open && (
        <div
          ref={box}
          className="border-border text-muted-foreground flex max-h-72 flex-col gap-1.5 overflow-y-auto border-s-2 ps-3 text-xs leading-5"
          data-testid="process-items"
        >
          {group.items.map((item, i) => (
            <ItemView key={i} item={item} />
          ))}
          {thinking !== '' && <p className="whitespace-pre-wrap italic">{thinking}</p>}
        </div>
      )}
    </div>
  );
}

function ItemView({ item }: { item: ProcessItem }) {
  switch (item.kind) {
    case 'thought':
      return <p className="whitespace-pre-wrap italic">{item.text}</p>;
    case 'step':
      return (
        <p className="font-mono text-[0.7rem] break-all">
          {item.text}
          {item.failed && <span className="text-destructive-foreground"> {W.process.failed}</span>}
        </p>
      );
  }
}
