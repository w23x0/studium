// 对话共用的订阅与恢复：完整记录与实时事件按行号合并，迟到的快照不盖掉新运行状态。
// 打开过的对话，记录留在内存里（最近 20 个）：再打开先画出来，后台只取新增的行（正本只追加），不再清空重下、不挂“正在同步”。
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

/** 打开过的对话最后一次的记录（离开时留下，再进来先用它）。 */
const CACHE_LIMIT = 20;
const cache = new Map<string, NumberedRecord[]>();
function remember(sessionId: string, records: NumberedRecord[]): void {
  cache.delete(sessionId);
  cache.set(sessionId, records);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function fromCache(sessionId: string): StreamState {
  const records = cache.get(sessionId);
  if (records === undefined || records.length === 0) return empty();
  return { ...empty(), records, loaded: true, recovering: false };
}

function mergeRecords(a: NumberedRecord[], b: NumberedRecord[]): NumberedRecord[] {
  const rows = new Map(a.map((r) => [r.line, r]));
  for (const row of b) rows.set(row.line, row);
  return [...rows.values()].sort((x, y) => x.line - y.line);
}

export function useSessionStream(
  sessionId: string,
  onError: (error: unknown) => void,
): SessionStream {
  const [state, setState] = useState<StreamState>(() => fromCache(sessionId));
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const reload = useRef<() => void>(() => undefined);
  useEffect(() => {
    let alive = true;
    let current = fromCache(sessionId);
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
      if (patch.records !== undefined && current.loaded) remember(sessionId, current.records);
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
      // 手上已有记录时在后台补，不显示“正在同步”
      const known = current.loaded ? (current.records.at(-1)?.line ?? 0) : 0;
      publish({
        recovering: known === 0,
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
          known > 0 ? known + 1 : undefined,
        );
        if (!alive) return;
        snapshotLine = result.records.at(-1)?.line ?? known;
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
