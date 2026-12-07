// 全局个人说明：<数据>/global-instructions.jsonl，只追加，与项目说明同构（支持版本号、修订历史与一键撤销）。
import { join } from 'node:path';
import type { ProjectInstructionsResponse } from '../shared/protocol.ts';
import { appendJsonl, readJsonl } from './knowledge/jsonl.ts';

export const GLOBAL_INSTRUCTIONS_LIMIT = 16000;

export interface GlobalInstructionRow {
  rev: number;
  at: string;
  by: 'learner' | 'loop';
  text: string;
  prevText: string;
  fromSession?: string;
  forLine?: number;
}

export class GlobalInstructionsStore {
  private readonly file: string;
  private rows: GlobalInstructionRow[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  onChange?: (rev: number) => void;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'global-instructions.jsonl');
  }

  async init(): Promise<void> {
    this.rows = await readJsonl<GlobalInstructionRow>(this.file);
  }

  view(): ProjectInstructionsResponse {
    const latest = this.rows.at(-1);
    return {
      text: latest?.text ?? '',
      rev: latest?.rev ?? 0,
      history: this.rows.map((r) => ({
        at: r.at,
        by: r.by,
        text: r.text,
        line: r.rev,
        ...(r.fromSession !== undefined ? { fromSession: r.fromSession } : {}),
      })),
      limit: GLOBAL_INSTRUCTIONS_LIMIT,
    };
  }

  set(
    rawText: string,
    opts: {
      by: 'learner' | 'loop';
      fromSession?: string;
      forLine?: number;
      expectedRev?: number;
      badRequest: (msg: string) => Error;
      conflict: (msg: string) => Error;
    },
  ): Promise<{ view: ProjectInstructionsResponse; prevText: string; changed: boolean }> {
    const op = this.queue.then(async () => {
      const text = rawText.trim();
      if (text.length > GLOBAL_INSTRUCTIONS_LIMIT) {
        throw opts.badRequest(
          `全局个人说明最多 ${String(GLOBAL_INSTRUCTIONS_LIMIT)} 字，现在是 ${String(text.length)} 字；请精简后再保存`,
        );
      }
      const current = this.view();
      if (opts.expectedRev !== undefined && opts.expectedRev !== current.rev) {
        throw opts.conflict('全局个人说明已有新版本；请刷新对照后再保存');
      }
      if (text === current.text) {
        return { view: current, prevText: current.text, changed: false };
      }
      const row: GlobalInstructionRow = {
        rev: current.rev + 1,
        at: new Date().toISOString(),
        by: opts.by,
        text,
        prevText: current.text,
        ...(opts.fromSession !== undefined ? { fromSession: opts.fromSession } : {}),
        ...(opts.forLine !== undefined ? { forLine: opts.forLine } : {}),
      };
      await appendJsonl(this.file, row);
      this.rows.push(row);
      this.onChange?.(row.rev);
      return { view: this.view(), prevText: row.prevText, changed: true };
    });
    this.queue = op.catch(() => undefined);
    return op;
  }
}
