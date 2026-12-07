// 2026-12-07 之前的旧版主对话只读归档页（#/p/<projectId>/legacy）。
import { useMemo, type ReactNode } from 'react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { Thread } from '@/components/assistant-ui/thread';
import { useSessionStream } from '../hooks/use-session-stream.ts';
import { ConnectionStatus } from './input/connection-status.tsx';
import { toUiMessages, type UiMessage } from '../thread-model.ts';
import type { ThreadGroup } from '../../shared/threads.ts';
import { W } from '../wording.ts';
import { TopBar } from './top-bar.tsx';

export function Conversation(props: {
  sessionId: string;
  projectId: string;
  projectTitle: string;
  titleOf: (id: string) => string | undefined;
  statusOf: (id: string) => { title: string; group: ThreadGroup } | undefined;
  headerExtra: ReactNode;
  onError: (e: unknown) => void;
  onProject: () => void;
}) {
  const { sessionId, onError, titleOf, statusOf } = props;
  const stream = useSessionStream(sessionId, onError);
  const { records } = stream;

  const messages = useMemo(
    () => toUiMessages(records, '', { running: false, titleOf, statusOf }),
    [records, titleOf, statusOf],
  );

  const runtime = useExternalStoreRuntime<UiMessage>({
    messages,
    isRunning: false,
    convertMessage: (m): ThreadMessageLike => ({
      id: m.id,
      role: m.role,
      content: m.text,
      metadata: {
        custom: {
          ...(m.line > 0 ? { line: m.line } : {}),
          sessionId,
          ...(m.at !== undefined ? { at: m.at } : {}),
          ...(m.edited ? { edited: m.edited } : {}),
          ...(m.reaction !== undefined ? { reaction: m.reaction } : {}),
          ...(m.card ? { card: m.card } : {}),
        },
      },
      ...(m.role === 'assistant'
        ? { status: { type: 'complete' as const, reason: 'stop' as const } }
        : {}),
    }),
    onNew: () => Promise.resolve(),
  });

  const header = (
    <div className="shrink-0 border-b">
      <TopBar
        crumbs={[
          {
            label: props.projectTitle || W.projectHome,
            onClick: props.onProject,
            testId: 'crumb-project',
          },
          { label: W.projectChat, testId: 'crumb-current' },
        ]}
        right={props.headerExtra}
      />
    </div>
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread
        draftKey={sessionId}
        readOnly
        banner={
          <p className="text-muted-foreground rounded-xl border px-3.5 py-2.5 text-xs">
            这里是旧版主对话的历史聊天归档（只读）。新开讨论与管理资料、外部工程目录请返回项目主页。
          </p>
        }
        connectionStatus={
          <ConnectionStatus
            recovering={stream.recovering}
            waitingForContent={stream.waitingForContent}
            error={stream.recoveryError}
            onRetry={stream.reload}
          />
        }
        header={header}
      />
    </AssistantRuntimeProvider>
  );
}
