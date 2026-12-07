// 通用单栏学习讨论串页面（深入 1–4 统一视图）：
// - `page === 'linear'`：现行交互式单栏讨论串（支持附图、划词引用、拆新串 spawn、热分叉 fork、快问归入项目、持久说明一键撤销）；
// - 旧版讨论串（`page !== 'linear'`）：同一单栏时间线内平静只读展示，仍可从任意历史消息拆新串继续。
import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { CornerUpLeftIcon, CornerUpRightIcon, FolderPlusIcon, GitBranchIcon } from 'lucide-react';
import { Thread, type LineageActionTarget } from '@/components/assistant-ui/thread';
import type { ComposerHandle } from '@/components/input/composer';
import { ConnectionStatus } from '@/components/input/connection-status';
import { Modal } from '@/components/input/modal';
import { ConversationControls } from '@/components/model/conversation-controls';
import { TopBar } from '@/components/top-bar';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { api } from '../../api.ts';
import { messageImageUrl, uploadMessageImages } from '../../api-images.ts';
import { useSessionStream } from '../../hooks/use-session-stream.ts';
import { useOpenSession } from '../../open-session.ts';
import { toUiMessages, type UiMessage } from '../../thread-model.ts';
import { W } from '../../wording.ts';
import type { ProjectSummary } from '../../../shared/protocol.ts';
import { isLinearLoop } from '../../../shared/quotes.ts';
import { latestContext } from '../../../shared/usage.ts';

export interface LearnPageProps {
  sessionId: string;
  title: string;
  projectId?: string;
  projectTitle?: string;
  projects: ProjectSummary[];
  headerExtra?: ReactNode;
  onError: (e: unknown) => void;
  onBackHome: () => void;
  onAssigned?: (projectId: string) => void;
}

interface BranchDialogState {
  mode: 'spawn' | 'fork';
  target: LineageActionTarget;
}

export function LearnPage(props: LearnPageProps) {
  const { sessionId, onError } = props;
  const stream = useSessionStream(sessionId, onError);
  const openSession = useOpenSession();
  const composerRef = useRef<ComposerHandle>(null);
  const [branchDialog, setBranchDialog] = useState<BranchDialogState | undefined>(undefined);
  const [branchText, setBranchText] = useState('');
  const [branchBusy, setBranchBusy] = useState(false);

  const opened = stream.records[0]?.record;
  const isLinear = opened?.type === 'session_opened' && isLinearLoop(opened.page);
  const readOnly = opened?.type === 'session_opened' && !isLinear;

  const messages = useMemo(
    () =>
      toUiMessages(stream.records, stream.draft, {
        sessionId,
        inherited: stream.inherited,
        ...(stream.lineage !== undefined ? { lineage: stream.lineage } : {}),
        running: stream.running,
        thinking: stream.thinking,
      }),
    [
      stream.records,
      stream.inherited,
      stream.lineage,
      stream.draft,
      stream.running,
      stream.thinking,
      sessionId,
    ],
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
          ...(m.sessionId !== undefined ? { sessionId: m.sessionId } : {}),
          ...(m.inherited ? { inherited: m.inherited } : {}),
          ...(m.at !== undefined ? { at: m.at } : {}),
          ...(m.edited ? { edited: m.edited } : {}),
          ...(m.reaction !== undefined ? { reaction: m.reaction } : {}),
          ...(m.editable ? { editable: m.editable } : {}),
          ...(m.quotes !== undefined ? { quotes: m.quotes } : {}),
          ...(m.images !== undefined ? { images: m.images } : {}),
          ...(m.process !== undefined ? { process: m.process } : {}),
          ...(m.id === 'draft' && stream.thinking !== '' ? { thinking: stream.thinking } : {}),
          ...(m.card !== undefined ? { card: m.card } : {}),
          ...(m.instructionsCard !== undefined ? { instructionsCard: m.instructionsCard } : {}),
          ...(m.routeNote !== undefined ? { routeNote: m.routeNote } : {}),
          ...(m.forkDivider !== undefined ? { forkDivider: m.forkDivider } : {}),
          ...(m.id === 'draft' && stream.activity !== undefined
            ? { activity: stream.activity }
            : {}),
        },
      },
      ...(m.role === 'assistant'
        ? {
            status:
              m.id === 'draft'
                ? { type: 'running' as const }
                : m.failed === true
                  ? { type: 'incomplete' as const, reason: 'error' as const }
                  : { type: 'complete' as const, reason: 'stop' as const },
          }
        : {}),
    }),
    onNew: async (m: AppendMessage) => {
      const text = m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
      await api.send(sessionId, text);
    },
  });

  const imageApi = useMemo(
    () => ({
      upload: (files: File[]) => uploadMessageImages(sessionId, files),
      url: (imageId: string) => messageImageUrl(sessionId, imageId),
    }),
    [sessionId],
  );

  if (opened?.type !== 'session_opened') {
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
  }

  const assignMenu =
    props.projectId === undefined && props.projects.length > 0 ? (
      <Menu>
        <MenuTrigger
          render={
            <Button variant="outline" size="sm" data-testid="assign-project-btn">
              <FolderPlusIcon />
              归入项目
            </Button>
          }
        />
        <MenuContent align="end" className="min-w-44">
          {props.projects.map((p) => (
            <MenuItem
              key={p.mainSessionId}
              onClick={() => {
                api
                  .assignThread(sessionId, p.mainSessionId)
                  .then(() => props.onAssigned?.(p.mainSessionId))
                  .catch(onError);
              }}
            >
              {p.title}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    ) : null;

  const header = (
    <div className="shrink-0 border-b">
      <TopBar
        crumbs={[
          {
            label:
              props.projectId !== undefined ? (props.projectTitle ?? W.projectHome) : W.quickAsk,
            onClick: props.onBackHome,
            testId: 'crumb-project',
          },
          { label: props.title, testId: 'crumb-current' },
        ]}
        right={
          <div className="flex items-center gap-1.5">
            {assignMenu}
            {props.headerExtra}
          </div>
        }
      />
      {stream.lineage !== undefined && (
        <div
          data-testid="lineage-bar"
          className="bg-muted/30 text-muted-foreground flex items-center gap-2 border-t px-4 py-1 text-xs"
        >
          {stream.lineage.kind === 'fork' ? (
            <GitBranchIcon className="size-3.5 shrink-0" />
          ) : (
            <CornerUpLeftIcon className="size-3.5 shrink-0" />
          )}
          <span>
            {stream.lineage.kind === 'fork' ? '分叉自' : '拆自'}
            <button
              type="button"
              className="text-foreground mx-1 font-medium underline-offset-2 hover:underline"
              onClick={() => openSession(stream.lineage?.parentSessionId ?? '')}
            >
              「{stream.lineage.parentTitle}」L{String(stream.lineage.line)}
            </button>
            {stream.lineage.excerpt !== undefined && (
              <span className="opacity-80">·「{stream.lineage.excerpt.slice(0, 60)}」</span>
            )}
          </span>
        </div>
      )}
    </div>
  );

  const submitBranch = async () => {
    if (branchDialog === undefined || branchBusy) return;
    const text = branchText.trim();
    if (branchDialog.mode === 'spawn' && text === '' && branchDialog.target.excerpt === undefined) {
      return;
    }
    setBranchBusy(true);
    try {
      const res = await api.createThread({
        ...(props.projectId !== undefined ? { projectId: props.projectId } : {}),
        ...(text !== '' ? { text } : {}),
        ...(branchDialog.mode === 'spawn'
          ? { spawnedFrom: branchDialog.target }
          : { forkedFrom: branchDialog.target }),
      });
      setBranchDialog(undefined);
      setBranchText('');
      openSession(res.session.sessionId);
    } catch (e) {
      onError(e);
    } finally {
      setBranchBusy(false);
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="learn-page"
      data-page={readOnly ? 'legacy' : 'linear'}
    >
      <AssistantRuntimeProvider runtime={runtime}>
        <Thread
          draftKey={sessionId}
          header={header}
          readOnly={readOnly}
          {...(readOnly
            ? {
                banner: (
                  <p className="text-muted-foreground rounded-xl border px-3.5 py-2.5 text-xs">
                    {W.oldLoop}
                  </p>
                ),
              }
            : {})}
          connectionStatus={
            <ConnectionStatus
              recovering={stream.recovering}
              waitingForContent={stream.waitingForContent}
              error={stream.recoveryError}
              onRetry={stream.reload}
            />
          }
          welcome={W.mainWelcome}
          placeholder={
            stream.running ? '可以接着写（这一轮答完后送达）…' : '提问、推算，或贴入你的尝试…'
          }
          running={stream.running}
          images={imageApi}
          composerHandle={composerRef}
          onStop={async () => {
            await api.stop(sessionId);
          }}
          onEditLast={async (text) => {
            await api.editLast(sessionId, text);
          }}
          onSend={async (text, quotes, images) => {
            await api.send(sessionId, text, quotes, images);
          }}
          onSpawn={(target) => {
            setBranchText('');
            setBranchDialog({ mode: 'spawn', target });
          }}
          {...(!readOnly
            ? {
                onFork: (target) => {
                  setBranchText('');
                  setBranchDialog({ mode: 'fork', target });
                },
              }
            : {})}
          onUndoInstructions={async (line) => {
            try {
              await api.undoInstructions(sessionId, line);
              stream.reload();
            } catch (e) {
              onError(e);
            }
          }}
          contextTokens={latestContext(stream.records)}
          modelControls={<ConversationControls key={sessionId} sessionId={sessionId} />}
        />
      </AssistantRuntimeProvider>

      {branchDialog !== undefined && (
        <Modal
          label={branchDialog.mode === 'spawn' ? '拆新串' : '从此处分叉'}
          onClose={() => {
            if (!branchBusy) setBranchDialog(undefined);
          }}
          className="flex w-[min(32rem,92vw)] flex-col gap-4 p-5"
        >
          <div className="flex items-center gap-2 text-base font-semibold">
            {branchDialog.mode === 'spawn' ? (
              <CornerUpRightIcon className="size-4" />
            ) : (
              <GitBranchIcon className="size-4" />
            )}
            <span>
              {branchDialog.mode === 'spawn'
                ? `从 L${String(branchDialog.target.line)} 拆出新讨论串`
                : `从 L${String(branchDialog.target.line)} 热分叉`}
            </span>
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {branchDialog.mode === 'spawn'
              ? '新起一条干净上下文，自动附上母串路标与拆出点附近的双边对话切片，专门攻克支线问题。'
              : '克隆截至这一行的上下文（不复制重编历史行号），在平行支线验证“要是换个条件会怎样”。'}
          </p>
          {branchDialog.target.excerpt !== undefined && (
            <blockquote className="text-muted-foreground border-s-2 ps-3 text-xs italic">
              「{branchDialog.target.excerpt}」
            </blockquote>
          )}
          <textarea
            autoFocus
            rows={3}
            value={branchText}
            onChange={(e) => setBranchText(e.target.value)}
            placeholder={
              branchDialog.mode === 'spawn'
                ? '写下要在这条新串里追问或深挖的问题…'
                : '写下分叉后的新假设或新问题（也可留空先建好分支）…'
            }
            className="bg-card focus:border-primary/50 w-full rounded-xl border p-3 text-sm leading-relaxed outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submitBranch();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={branchBusy}
              onClick={() => setBranchDialog(undefined)}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={
                branchBusy ||
                (branchDialog.mode === 'spawn' &&
                  branchText.trim() === '' &&
                  branchDialog.target.excerpt === undefined)
              }
              onClick={() => void submitBranch()}
            >
              {branchBusy ? '正在开启…' : branchDialog.mode === 'spawn' ? '开启新串' : '创建分叉'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
