import { useSyncExternalStore } from 'react';
import { AlertCircleIcon, LoaderCircleIcon, WifiOffIcon } from 'lucide-react';
import { getConnectionState, retryConnection, subscribeConnection } from '../../api.ts';

export function ConnectionStatus(props: {
  recovering: boolean;
  waitingForContent?: boolean;
  error?: string | undefined;
  onRetry: () => void;
}) {
  const connection = useSyncExternalStore(subscribeConnection, getConnectionState);
  const disconnected = connection === 'offline' || connection === 'reconnecting';
  if (
    connection === 'connected' &&
    !props.recovering &&
    !props.waitingForContent &&
    props.error === undefined
  )
    return null;
  const text =
    connection === 'offline'
      ? '网络已断开，输入的草稿会保留。'
      : connection === 'reconnecting'
        ? '连接中断，正在重连…'
        : props.error !== undefined
          ? '消息同步失败，草稿会保留。'
          : connection === 'connecting'
            ? '正在连接…'
            : props.waitingForContent && !props.recovering
              ? '连接已恢复，等待这一段内容补齐…'
              : '正在同步消息…';
  return (
    <div
      role="status"
      className="text-muted-foreground flex items-center gap-2 px-1 text-xs"
      title={props.error}
    >
      {props.error !== undefined && !disconnected ? (
        <AlertCircleIcon className="size-3.5 shrink-0" />
      ) : disconnected ? (
        <WifiOffIcon className="size-3.5 shrink-0" />
      ) : (
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin" />
      )}
      <span>{text}</span>
      {(disconnected || props.error !== undefined) && (
        <button
          type="button"
          className="ml-auto min-h-9 shrink-0 px-2 underline"
          onClick={() => {
            if (connection !== 'connected') retryConnection();
            else props.onRetry();
          }}
        >
          重试
        </button>
      )}
    </div>
  );
}
