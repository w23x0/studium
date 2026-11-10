// 学习页（会话/学习对话.md §11）：一次学习只有一条上下文。W23 起新开的是标准学习环境（env-page.tsx：页面 + 对话栏）；
// 旧版学习页开的（W12–W22 的竖流与更早的）只读，在 stream-page.tsx 里照旧竖流显示。
import { useEffect, useState, type ReactNode } from 'react';
import type { NumberedRecord } from '../../../shared/records.ts';
import { api } from '../../api.ts';
import { EnvPage } from './env-page.tsx';
import { StreamPage } from './stream-page.tsx';

export interface LearnPageProps {
  sessionId: string;
  title: string;
  projectTitle: string;
  headerExtra: ReactNode;
  onError: (e: unknown) => void;
  onProject: () => void;
}

/** 订阅到的这次学习：记录、正在写的字、在不在跑、正在做什么、读完没有。 */
export interface LearnStream {
  records: NumberedRecord[];
  draft: string;
  running: boolean;
  /** 正在做什么（W12 §4.5：程序从工具调用得出的一行）。 */
  activity: string | undefined;
  /** 正在流出来的思考概要（成块记进正本后清掉）。 */
  thinking: string;
  loaded: boolean;
}

export function LearnPage(props: LearnPageProps) {
  const stream = useStream(props.sessionId, props.onError);
  const opened = stream.records[0]?.record;
  if (opened?.type !== 'session_opened') return null;
  if (opened.page === 'env') return <EnvPage {...props} stream={stream} />;
  return <StreamPage {...props} stream={stream} />;
}

/** 订阅这次学习的记录、正在写的字、在不在跑、正在做什么（同对话页的外壳，学习页自己一份）。 */
function useStream(sessionId: string, onError: (e: unknown) => void): LearnStream {
  const [records, setRecords] = useState<NumberedRecord[]>([]);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [activity, setActivity] = useState<string | undefined>(undefined);
  const [thinking, setThinking] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    const stop = api.events((e) => {
      if (e.sessionId !== sessionId) return;
      if (e.type === 'delta') {
        setDraft((d) => d + e.text);
        setActivity(undefined);
      }
      // 正在做什么（W12 §4.5）：正在写的那段记下后上页面，这里换成这一行
      if (e.type === 'activity') {
        setActivity(e.text);
        setDraft('');
      }
      if (e.type === 'thinking') {
        setThinking((t) => t + e.text);
        setActivity(undefined);
      }
      if (e.type === 'running') {
        setRunning(e.running);
        if (!e.running) {
          setDraft('');
          setActivity(undefined);
          setThinking('');
        }
      }
      if (e.type === 'record') {
        // 这一轮最后写的话记下就已经在页面上了，正在写的那段随之收起
        if (e.record.type === 'assistant_message') setDraft('');
        if (e.record.type === 'model_raw') setThinking('');
        setRecords((rs) =>
          rs.some((r) => r.line === e.line) ? rs : [...rs, { line: e.line, record: e.record }],
        );
      }
    });
    api
      .records(sessionId)
      .then((r) => {
        if (!alive) return;
        setRecords((rs) => {
          const byLine = new Map(r.records.map((x) => [x.line, x]));
          for (const x of rs) byLine.set(x.line, x);
          return [...byLine.values()].sort((a, b) => a.line - b.line);
        });
        setRunning(r.running);
        setLoaded(true);
      })
      .catch(onError);
    return () => {
      alive = false;
      stop();
    };
  }, [sessionId, onError]);
  return { records, draft, running, activity, thinking, loaded };
}
