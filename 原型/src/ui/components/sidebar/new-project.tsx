// 新建项目（版式照 T3 Code 新对话的大标题 + 输入卡片）：项目名由学习者自己起；想学什么可以先写一句，作为项目对话的第一句发出，然后进项目对话接着谈。
import { useState, type ReactNode } from 'react';
import { ArrowUpIcon, LoaderCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { W } from '../../wording.ts';

const S = W.sidebar;

export function NewProject(props: {
  header: ReactNode;
  onCreated: (mainSessionId: string) => void;
  onError: (e: unknown) => void;
}) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = () => {
    const n = name.trim();
    const t = text.trim();
    if (n === '' || busy) return;
    setBusy(true);
    api
      .createProject(n)
      .then(async (r) => {
        // 项目已经建好：第一句没发出去也进项目对话（报错），不留在这页让人再点一次又建一个
        if (t !== '') {
          try {
            await api.send(r.mainSessionId, t);
          } catch (e) {
            props.onError(e);
          }
        }
        props.onCreated(r.mainSessionId);
      })
      .catch((e: unknown) => {
        setBusy(false);
        props.onError(e);
      });
  };
  return (
    <div data-testid="new-project" className="flex h-full flex-col">
      {props.header}
      <div className="flex flex-1 flex-col items-center justify-center px-(--gutter) pb-[14vh]">
        <form
          className="flex w-full max-w-(--chat-content-max-width) flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <div className="flex flex-col items-center gap-2 text-center">
            <h2 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
              想学点什么？
            </h2>
            <p className="text-muted-foreground text-sm">
              给项目起个名字；想学的东西可以先写一句，作为项目对话的第一句发出去。
            </p>
          </div>
          <div className="composer-surface flex flex-col">
            <input
              autoFocus
              aria-label={S.newName}
              data-testid="new-project-name"
              placeholder={S.newNamePlaceholder}
              className="placeholder:text-muted-foreground/70 w-full bg-transparent px-3.5 pt-3.5 pb-2 text-[0.9375rem] font-medium outline-none"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div className="bg-border mx-3.5 h-px" />
            <textarea
              aria-label={S.newAsk}
              data-testid="new-project-input"
              rows={3}
              placeholder={S.newPlaceholder}
              className="placeholder:text-muted-foreground/70 max-h-60 min-h-20 w-full resize-none bg-transparent px-3.5 pt-2.5 text-[0.9375rem] leading-6 outline-none"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  go();
                }
              }}
            />
            <div className="flex items-center justify-between gap-2 px-3.5 pt-1 pb-2.5">
              <span className="text-muted-foreground text-xs">{S.newAsk}</span>
              <Button
                type="submit"
                size="sm"
                className="rounded-full px-3"
                disabled={busy || name.trim() === ''}
              >
                {busy ? <LoaderCircleIcon className="animate-spin" /> : <ArrowUpIcon />}
                {S.newGo}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
