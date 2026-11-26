// 学习页（会话/学习对话.md §11）：一次学习只有一条上下文。W23 起新开的是标准学习环境（env-page.tsx：页面 + 对话栏）；
// 旧版学习页开的（W12–W22 的竖流与更早的）只读，在 stream-page.tsx 里照旧竖流显示。
import type { ReactNode } from 'react';
import type { WorkspacePageTarget } from '../../../shared/protocol-workspace.ts';
import { useSessionStream, type SessionStream } from '../../hooks/use-session-stream.ts';
import { ConnectionStatus } from '../input/connection-status.tsx';
import { EnvPage } from './env-page.tsx';
import { StreamPage } from './stream-page.tsx';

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
  if (opened.page === 'env' || opened.page === 'blocks')
    return <EnvPage {...props} stream={stream} />;
  return <StreamPage {...props} stream={stream} />;
}
