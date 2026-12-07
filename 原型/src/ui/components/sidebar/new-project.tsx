// 新建项目：起好项目名；若同时写了第一个问题，直接在该项目下开启首条通用学习讨论串。
import { useState, type ReactNode } from 'react';
import { ArrowUpIcon, LoaderCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { W } from '../../wording.ts';

const S = W.sidebar;

export function NewProject(props: {
  header: ReactNode;
  onCreated: (mainSessionId: string, firstThreadId?: string) => void;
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
        let firstThreadId: string | undefined;
        if (t !== '') {
          try {
            const created = await api.createThread({ projectId: r.mainSessionId, text: t });
            firstThreadId = created.session.sessionId;
          } catch (e) {
            props.onError(e);
          }
        }
        props.onCreated(r.mainSessionId, firstThreadId);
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
            <h2 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">新建项目</h2>
            <p className="text-muted-foreground text-sm">
              给项目起个名字；若已有具体问题，可直接写在下面立即开启第一条讨论串（也可留空先进项目主页配置资料与工程目录）。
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
              placeholder="第一个问题（可选，留空直接进入项目主页）…"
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
