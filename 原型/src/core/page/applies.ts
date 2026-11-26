// 页面改动在学习者浏览器里应用了没有（W23）：页面工具记下一行 page_change 后，等开着这次学习页的浏览器先说一声收到、
// 再交回应用后的加载报错，写进这次工具结果。超时只说明未收到回执，不能据此判断学习者在不在。几个标签页都开着时先到的算。
// 浏览器可能比工具先到（记下那一行就推出去了）：先到的话暂存一会儿。

/** 等浏览器确认收到改动的时限。 */
const ACK_MS = 3000;
/** 收到之后最多等这么久交回结果（整页重载的改动要重新加载一遍）。 */
const RESULT_MS = 10_000;
/** 先到的回话留多久。 */
const EARLY_MS = 30_000;

export interface Applied {
  errors: string[];
}

type ApplyResult = Applied | { timeout: 'received' | 'result'; waitMs: number };

export class PageApplies {
  private readonly waiting = new Map<
    string,
    { received: () => void; done: (r: Applied) => void }
  >();
  private readonly early = new Map<string, { at: number; done?: Applied }>();
  /** 等过没等到的（结果再来就是迟到的）。 */
  private readonly gaveUp = new Set<string>();

  /** 等第 line 行的改动应用完；超时区分未确认收到和未交回应用结果。 */
  wait(loopId: string, line: number): Promise<ApplyResult> {
    const key = keyOf(loopId, line);
    this.sweep();
    const got = this.early.get(key);
    this.early.delete(key);
    if (got?.done !== undefined) return Promise.resolve(got.done);
    return new Promise((resolve) => {
      let received = got !== undefined;
      const giveUp = () => {
        this.waiting.delete(key);
        this.gaveUp.add(key);
        if (this.gaveUp.size > 500) this.gaveUp.delete(this.gaveUp.values().next().value ?? '');
        resolve({
          timeout: received ? 'result' : 'received',
          waitMs: received ? RESULT_MS : ACK_MS,
        });
      };
      let timer = setTimeout(giveUp, received ? RESULT_MS : ACK_MS);
      this.waiting.set(key, {
        received: () => {
          if (received) return;
          received = true;
          clearTimeout(timer);
          timer = setTimeout(giveUp, RESULT_MS);
        },
        done: (r) => {
          clearTimeout(timer);
          this.waiting.delete(key);
          resolve(r);
        },
      });
    });
  }

  /** 浏览器说收到了第 line 行的改动（开始应用）。 */
  received(loopId: string, line: number): void {
    const key = keyOf(loopId, line);
    const w = this.waiting.get(key);
    if (w !== undefined) w.received();
    else if (!this.early.has(key)) this.early.set(key, { at: Date.now() });
  }

  /**
   * 浏览器交回应用结果。返回 'late' = 工具已经等过、返回了（结果迟到，由调用方记进正本，下一轮告诉模型）。
   */
  done(loopId: string, line: number, errors: string[]): 'waited' | 'early' | 'late' {
    const key = keyOf(loopId, line);
    const w = this.waiting.get(key);
    if (w !== undefined) {
      w.done({ errors });
      return 'waited';
    }
    if (this.gaveUp.has(key)) {
      this.gaveUp.delete(key);
      return 'late';
    }
    this.early.set(key, { at: Date.now(), done: { errors } });
    return 'early';
  }

  private sweep(): void {
    const old = Date.now() - EARLY_MS;
    for (const [k, v] of this.early) if (v.at < old) this.early.delete(k);
  }
}

function keyOf(loopId: string, line: number): string {
  return `${loopId}:${String(line)}`;
}
