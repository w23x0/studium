// 学习页（会话/学习对话.md §11）：一次学习只有一条上下文。现行块页面走 env-page.tsx；
// 旧版学习页留下的历史会话只读展示对话消息，不再保留旧页面兼容重放。
import type { ReactNode } from 'react';
import { PlainMarkdown } from '@/components/assistant-ui/markdown-text';
import { isPageLoop } from '../../../shared/page-blocks.ts';
import type { WorkspacePageTarget } from '../../../shared/protocol-workspace.ts';
import { useSessionStream, type SessionStream } from '../../hooks/use-session-stream.ts';
import { toUiMessages } from '../../thread-model.ts';
import { W } from '../../wording.ts';
import { WP } from '../../wording-page.ts';
import { ConnectionStatus } from '../input/connection-status.tsx';
import { TopBar } from '../top-bar.tsx';
import { EnvPage } from './env-page.tsx';

export interface LearnPageProps {
  sessionId: string;
  title: string;
  projectTitle: string;
  headerExtra: ReactNode;
  onError: (e: unknown) => void;
  onProject: () => void;
  reveal?: (WorkspacePageTarget & { request: number }) | undefined;
}

export type LearnStream = SessionStream;

export function LearnPage(props: LearnPageProps) {
  const stream = useSessionStream(props.sessionId, props.onError);
  const opened = stream.records[0]?.record;
  if (opened?.type !== 'session_opened')
    return (
      <div className="p-4">
        <ConnectionStatus
          recovering={stream.recovering}
          waitingForContent={stream.waitingForContent}
          error={stream.recoveryError}
          onRetry={stream.reload}
        />
      </div>
    );
  if (isPageLoop(opened.page)) return <EnvPage {...props} stream={stream} />;
  const messages = toUiMessages(stream.records, '', {});
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="learn-page" data-page="legacy">
      <div className="shrink-0 border-b">
        <TopBar
          crumbs={[
            {
              label: props.projectTitle || W.projectHome,
              onClick: props.onProject,
              testId: 'crumb-project',
            },
            { label: props.title, testId: 'crumb-current' },
          ]}
          right={props.headerExtra}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-(--gutter) py-4">
        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4">
          <p className="text-muted-foreground rounded-lg border px-3 py-2 text-xs">{WP.oldLoop}</p>
          {messages.map((m) =>
            m.role === 'user' ? (
              <div
                key={m.id}
                className="bg-muted ms-auto max-w-[90%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap"
              >
                {m.text}
              </div>
            ) : m.role === 'assistant' ? (
              <div key={m.id} className="text-sm leading-relaxed">
                <PlainMarkdown text={m.text} streaming={false} />
              </div>
            ) : (
              <p key={m.id} className="text-muted-foreground text-xs">
                {m.text}
              </p>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
