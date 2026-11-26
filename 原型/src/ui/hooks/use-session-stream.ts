// 对话共用的订阅与恢复：完整记录与实时事件按行号合并，迟到的快照不盖掉新运行状态。
import { useEffect, useRef, useState } from 'react';
import type { NumberedRecord } from '../../shared/records.ts';
import { api, subscribeResync } from '../api.ts';

/** 主模型正在写的一个工具调用（参数是还没写完的 JSON）。 */
export interface ToolDraft {
  id: string;
  name: string;
  json: string;
}

export interface SessionStream {
  records: NumberedRecord[];
  draft: string;
  /** 正在写的工具调用（块页面边写边显示用）；生效或跑完就收掉。 */
  tools: ToolDraft[];
  running: boolean;
  activity: string | undefined;
  thinking: string;
  loaded: boolean;
  recovering: boolean;
  waitingForContent: boolean;
  recoveryError: string | undefined;
  reload: () => void;
}

type StreamState = Omit<SessionStream, 'reload'>;
const empty = (): StreamState => ({
  records: [],
  draft: '',
  tools: [],
  running: false,
  activity: undefined,
  thinking: '',
  loaded: false,
  recovering: true,
  waitingForContent: false,
  recoveryError: undefined,
});

function mergeRecords(a: NumberedRecord[], b: NumberedRecord[]): NumberedRecord[] {
  const rows = new Map(a.map((r) => [r.line, r]));
  for (const row of b) rows.set(row.line, row);
  return [...rows.values()].sort((x, y) => x.line - y.line);
}

export function useSessionStream(
  sessionId: string,
  onError: (error: unknown) => void,
): SessionStream {
  const [state, setState] = useState<StreamState>(empty);
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const reload = useRef<() => void>(() => undefined);
  useEffect(() => {
    let alive = true;
    let current = empty();
    let inFlight = false;
    let again = false;
    let controller: AbortController | undefined;
    let runningVersion = 0;
    // 恢复中不拼接缺过一段的流式片段；等一个完整消息边界后再接流，避免快照与半截重复。
    let suppressStream = true;
    let snapshotLine = 0;
    let lastRecordEvent = 0;
    const publish = (patch: Partial<StreamState>) => {
      if (!alive) return;
      current = { ...current, ...patch };
      setState(current);
    };
    publish({});

    const refresh = async () => {
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      suppressStream = true;
      const version = runningVersion;
      controller = new AbortController();
      publish({
        recovering: true,
        waitingForContent: false,
        recoveryError: undefined,
        draft: '',
        tools: [],
        thinking: '',
        activity: undefined,
      });
      try {
        const result = await api.records(
          sessionId,
          AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        );
        if (!alive) return;
        snapshotLine = result.records.at(-1)?.line ?? 0;
        const running = runningVersion === version ? result.running : current.running;
        // 快照可能比这条事件连接更早看到完整回复；旧增量读完前不能再次拼到正文。
        suppressStream = lastRecordEvent <= snapshotLine;
        publish({
          records: mergeRecords(result.records, current.records),
          running,
          loaded: true,
          recovering: false,
          waitingForContent: suppressStream && running,
          draft: '',
          thinking: '',
          activity: undefined,
        });
      } catch (error) {
        if (!alive) return;
        publish({
          recovering: false,
          recoveryError: error instanceof Error ? error.message : String(error),
        });
        // 初次打开的失败仍走原来的全局错误入口；后续恢复失败就地提供重试。
        if (!current.loaded) errorHandler.current(error);
      } finally {
        inFlight = false;
        if (alive && again) {
          again = false;
          void refresh();
        }
      }
    };
    reload.current = () => {
      void refresh();
    };
    const stop = api.events((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.type === 'record') {
        const record = event.record;
        lastRecordEvent = Math.max(lastRecordEvent, event.line);
        if (!inFlight && event.line > snapshotLine) suppressStream = false;
        const patch: Partial<StreamState> = {
          records: mergeRecords(current.records, [{ line: event.line, record }]),
          ...(!suppressStream ? { waitingForContent: false } : {}),
        };
        if (record.type === 'assistant_message') {
          patch.draft = '';
        }
        if (record.type === 'model_raw') {
          patch.thinking = '';
          // 工具结果回来了：那次调用不再是“正在写”
          const done = toolResultIds(record.payload);
          if (done.size > 0) patch.tools = current.tools.filter((t) => !done.has(t.id));
        }
        if (record.type === 'page_ops') {
          // 页面工具一次一个地生效：最早那个正在写的页面调用就是这一行
          const i = (patch.tools ?? current.tools).findIndex((t) => isPageTool(t.name));
          if (i >= 0) patch.tools = (patch.tools ?? current.tools).filter((_, k) => k !== i);
        }
        publish(patch);
      } else if (event.type === 'running') {
        runningVersion++;
        publish({
          running: event.running,
          waitingForContent: event.running && !inFlight && suppressStream,
          ...(!event.running ? { draft: '', tools: [], thinking: '', activity: undefined } : {}),
        });
      } else if (!inFlight && !suppressStream && current.running) {
        if (event.type === 'delta')
          publish({ draft: current.draft + event.text, activity: undefined });
        if (event.type === 'thinking')
          publish({ thinking: current.thinking + event.text, activity: undefined });
        if (event.type === 'activity') publish({ activity: event.text, draft: '' });
        if (event.type === 'tool_input') {
          const had = current.tools.find((t) => t.id === event.id);
          if (had === undefined) {
            if (event.name !== undefined)
              publish({
                tools: [...current.tools, { id: event.id, name: event.name, json: event.delta }],
              });
          } else {
            publish({
              tools: current.tools.map((t) =>
                t.id === event.id ? { ...t, json: t.json + event.delta } : t,
              ),
            });
          }
        }
      }
    });
    const stopRecovery = subscribeResync(() => {
      void refresh();
    });
    void refresh();
    return () => {
      alive = false;
      controller?.abort();
      stop();
      stopRecovery();
      reload.current = () => undefined;
    };
  }, [sessionId]);
  return { ...state, reload: () => reload.current() };
}

/** 名字是不是块页面的改页面工具（各家适配器会加前缀，如 mcp__studium__page）。 */
export function isPageTool(name: string): boolean {
  return name === 'page' || name.endsWith('__page');
}

/** 原始消息里的工具结果对应哪些调用。 */
function toolResultIds(payload: unknown): Set<string> {
  const out = new Set<string>();
  const content = (payload as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return out;
  for (const b of content) {
    const x = b as { type?: unknown; tool_use_id?: unknown };
    if (x.type === 'tool_result' && typeof x.tool_use_id === 'string') out.add(x.tool_use_id);
  }
  return out;
}
