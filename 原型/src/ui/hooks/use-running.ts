// 哪些对话正在跑（左栏的转圈）：从事件流里的 running 跟，打开页面之后才知道；一个订阅，各处共用。
import { useSyncExternalStore } from 'react';
import { api } from '../api.ts';

let running: Readonly<Record<string, true>> = {};
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  stop ??= api.events((e) => {
    if (e.type !== 'running') return;
    if (e.running === (running[e.sessionId] === true)) return;
    running = e.running
      ? { ...running, [e.sessionId]: true }
      : Object.fromEntries(Object.entries(running).filter(([id]) => id !== e.sessionId));
    for (const l of listeners) l();
  });
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      stop?.();
      stop = undefined;
    }
  };
}

/** 正在跑的对话（id → true）。 */
export function useRunning(): Readonly<Record<string, true>> {
  return useSyncExternalStore(subscribe, () => running);
}
