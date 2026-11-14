import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { workspaceApi } from '../../api-workspace.ts';
import { useLoad } from '../../hooks/use-load.ts';
import { shortTime } from '../../evidence-model.ts';
import { MaterialText } from './material-text.tsx';
import { Loading } from '../evidence/parts.tsx';

export function ExcerptView(props: {
  session: string;
  line: number;
  onOpen: (id: string) => void;
}) {
  const r = useLoad(
    `excerpt:${props.session}:${String(props.line)}`,
    () => workspaceApi.excerpt(props.session, props.line),
    false,
  );
  if (!r.data) return <Loading error={r.error} />;
  const d = r.data;
  return (
    <div className="flex flex-col gap-5" data-testid="conversation-excerpt">
      <header className="flex flex-col gap-2">
        <p className="text-muted-foreground text-xs">{d.projectTitle}</p>
        <h2 className="text-lg font-medium">{d.sessionTitle}</h2>
        <p className="text-muted-foreground text-xs leading-relaxed">
          这里是对话原文。当前学习页的内容和位置可能已经调整。
        </p>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => props.onOpen(d.sessionId)}
        >
          打开当前对话
        </Button>
      </header>
      {d.messages.map((m) => (
        <article
          key={m.line}
          className={cn(
            'rounded-xl border p-4',
            m.line === d.line ? 'border-primary/40 bg-primary/5' : 'bg-card',
          )}
        >
          <div className="text-muted-foreground mb-3 flex flex-wrap gap-x-3 text-xs">
            <span>{m.role === 'user' ? '你' : 'Studium'}</span>
            <time>{shortTime(m.at)}</time>
            {m.edited && <span>已编辑</span>}
          </div>
          <MaterialText text={m.text} className="break-words text-sm" />
        </article>
      ))}
    </div>
  );
}
