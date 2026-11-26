// 哪些对话正在跑（左栏的转圈）：从事件流里的 running 跟，打开页面之后才知道；一个订阅，各处共用。
import { useSyncExternalStore } from 'react';
import { api, subscribeResync } from '../api.ts';

let running: Readonly<Record<string, true>> = {};
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (stop === undefined) {
    const events = api.events((e) => {
      if (e.type !== 'running') return;
      if (e.running === (running[e.sessionId] === true)) return;
      running = e.running
        ? { ...running, [e.sessionId]: true }
        : Object.fromEntries(Object.entries(running).filter(([id]) => id !== e.sessionId));
      emit();
    });
    // 断过线：中间漏掉的“跑完了”收不到，宁可先不转圈，等下一次事件
    const resync = subscribeResync(() => {
      running = {};
      emit();
    });
    stop = () => {
      events();
      resync();
    };
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      stop?.();
      stop = undefined;
      // 没人听的这段时间收不到事件，留着的状态可能过时
      running = {};
    }
  };
}

/** 正在跑的对话（id → true）。 */
export function useRunning(): Readonly<Record<string, true>> {
  return useSyncExternalStore(subscribe, () => running);
}
