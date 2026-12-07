// 对话共用的订阅与恢复：完整记录（含热分叉继承前缀与派生来源）与实时事件按行号合并。
import { useEffect, useRef, useState } from 'react';
import type { LineageView } from '../../shared/protocol.ts';
import type { NumberedRecord } from '../../shared/records.ts';
import { api, subscribeResync } from '../api.ts';

export interface ToolDraft {
  id: string;
  name: string;
  json: string;
}

export interface SessionStream {
  records: NumberedRecord[];
  inherited: NumberedRecord[];
  lineage: LineageView | undefined;
  draft: string;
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
  inherited: [],
  lineage: undefined,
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

interface CachedSession {
  records: NumberedRecord[];
  inherited: NumberedRecord[];
  lineage: LineageView | undefined;
}

const CACHE_LIMIT = 20;
const cache = new Map<string, CachedSession>();
function remember(sessionId: string, entry: CachedSession): void {
  cache.delete(sessionId);
  cache.set(sessionId, entry);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function fromCache(sessionId: string): StreamState {
  const entry = cache.get(sessionId);
  if (entry === undefined || entry.records.length === 0) return empty();
  return {
    ...empty(),
    records: entry.records,
    inherited: entry.inherited,
    lineage: entry.lineage,
    loaded: true,
    recovering: false,
  };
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
    let suppressStream = true;
    let snapshotLine = 0;
    let lastRecordEvent = 0;
    const publish = (patch: Partial<StreamState>) => {
      if (!alive) return;
      current = { ...current, ...patch };
      setState(current);
      if (patch.records !== undefined && current.loaded) {
        remember(sessionId, {
          records: current.records,
          inherited: current.inherited,
          lineage: current.lineage,
        });
      }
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
        suppressStream = lastRecordEvent <= snapshotLine;
        publish({
          records: mergeRecords(result.records, current.records),
          ...(known === 0
            ? {
                inherited: result.inherited ?? [],
                lineage: result.lineage,
              }
            : {}),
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
      if (event.type === 'global_instructions' || event.sessionId !== sessionId) return;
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
          const done = toolResultIds(record.payload);
          if (done.size > 0) patch.tools = current.tools.filter((t) => !done.has(t.id));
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
        if (event.type === 'delta') {
          publish({ draft: current.draft + event.text, activity: undefined });
        }
        if (event.type === 'thinking') {
          publish({ thinking: current.thinking + event.text, activity: undefined });
        }
        if (event.type === 'activity') publish({ activity: event.text, draft: '' });
        if (event.type === 'tool_input') {
          const had = current.tools.find((t) => t.id === event.id);
          if (had === undefined) {
            if (event.name !== undefined) {
              publish({
                tools: [...current.tools, { id: event.id, name: event.name, json: event.delta }],
              });
            }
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
