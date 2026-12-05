// 学习页（`docs/设计/会话/学习对话.md` §11）：管学习者在页面 / 交互块上的操作（攒着 / 等回应立刻推）、运行时报错，
// 以及每轮附给学习对话的事。
import { localMinute } from '../../shared/time.ts';
import type { Hub } from '../hub.ts';

/** 学习者连续的操作在这么久之内合成一条。 */
const MERGE_MS = 4000;

export interface ScreensDeps {
  hub: () => Hub;
  iso: () => string;
  /** 学习对话还开着（没结束）；不是就抛 BadRequestError。 */
  assertOpen: (loopId: string) => Promise<void>;
  badRequest: (message: string) => Error;
}

export class Screens {
  private readonly buffers = new Map<
    string,
    { items: { component: string; text: string; state: boolean }[]; timer: NodeJS.Timeout }
  >();

  constructor(private readonly o: ScreensDeps) {}

  private get hub(): Hub {
    return this.o.hub();
  }

  /**
   * 交互块发出的一句话（学习者的操作），都交给学习对话：等回应的立刻跑一轮，别的攒着、连续的合成一条；
   * “现在的状态”只留最后一次（照 MCP Apps 的 update-model-context）。
   */
  async act(
    loopId: string,
    req: { component: string; text: string; awaited: boolean; state?: boolean },
  ): Promise<void> {
    await this.o.assertOpen(loopId);
    const state = req.state === true;
    if (req.component.length > 60) throw this.o.badRequest('component 太长');
    const buf = this.buffers.get(loopId);
    if (buf !== undefined) clearTimeout(buf.timer);
    const items = [...(buf?.items ?? []), { component: req.component, text: req.text, state }];
    const timer = setTimeout(() => {
      this.flush(loopId, false).catch((e: unknown) => {
        console.error('组件操作落盘失败：', e);
      });
    }, MERGE_MS);
    this.buffers.set(loopId, { items, timer });
    if (req.awaited && !state) await this.flush(loopId, true);
  }

  private async flush(loopId: string, awaited: boolean): Promise<void> {
    const buf = this.buffers.get(loopId);
    if (buf === undefined) return;
    clearTimeout(buf.timer);
    this.buffers.delete(loopId);
    // 连续的合成一条：同一个交互块的并在一起；状态只留同一个块的最后一次
    const groups = new Map<string, { component: string; state: boolean; texts: string[] }>();
    for (const it of buf.items) {
      const k = `${it.component}|${String(it.state)}`;
      const g = groups.get(k) ?? { component: it.component, state: it.state, texts: [] };
      if (it.state) g.texts = [it.text];
      else g.texts.push(it.text);
      groups.set(k, g);
    }
    for (const g of groups.values()) {
      const text = g.texts.join('；');
      const line = await this.hub.record(loopId, {
        type: 'component_action',
        at: this.o.iso(),
        component: g.component,
        text,
        awaited: awaited && !g.state,
        ...(g.state ? { state: true as const } : {}),
      });
      if (g.state || !awaited) continue;
      // 等回应的操作当场交给学习对话：身份是学习者，和说的话一样；在跑就排到这一轮之后
      await this.hub.send(
        loopId,
        { role: 'learner', text: `${onWhat(g.component)}${text}` },
        { recorded: line },
      );
    }
  }

  /** 交互块或页面在学习者那边运行时报错：记一条，下一轮附给学习对话（preface）。 */
  async error(loopId: string, component: string, version: number, message: string): Promise<void> {
    await this.hub.record(loopId, {
      type: 'component_error',
      at: this.o.iso(),
      component,
      version,
      message: message.slice(0, 2000),
    });
  }

  /**
   * 上一轮之后别人造成、学习对话还不知道的事（块页面 §4）：学习者在交互块上的操作（没等回应的）、“现在的状态”（每块
   * 最后一次）、浏览器报错、工具返回之后才到的显示报错。每条带块的名字与版本；不附整页、不附顺序。从正本现算（上一条
   * turn_context 之后），重启也不丢。学习者的话本身作为这一轮的输入另交。
   */
  async preface(loopId: string): Promise<string> {
    const records = await this.hub.records(loopId);
    // 轮末回执只确认投递，不消费这一轮期间新来的页面事件。
    const lastCtx =
      records
        .filter(({ record: r }) => r.type === 'turn_context' && r.deliveredContext === undefined)
        .at(-1)?.line ?? 0;
    const since = records.filter((r) => r.line > lastCtx);
    const lastState = new Map<string, number>();
    for (const { line, record: r } of since) {
      if (r.type === 'component_action' && r.state === true) lastState.set(r.component, line);
    }
    return since
      .flatMap(({ line, record: r }) => {
        const head = `[第 ${String(line)} 行 · ${localMinute(r.at)}]`;
        if (r.type === 'component_action' && r.state === true) {
          return lastState.get(r.component) === line
            ? [`${head} ${onWhat(r.component)}现在的状态：${r.text}`]
            : [];
        }
        if (r.type === 'component_error') {
          const where =
            r.component === '页面'
              ? '页面'
              : `块 ${r.component}${r.version > 0 ? `（第 ${String(r.version)} 版）` : ''}`;
          return [`${head} ${where}在学习者的浏览器里报错：${r.message}`];
        }
        if (r.type === 'component_action' && !r.awaited) {
          return [`${head} ${onWhat(r.component)}${r.text}`];
        }
        if (r.type === 'page_applied' && r.late === true && r.errors.length > 0) {
          return [
            `${head} 你第 ${String(r.line)} 行的页面操作后来在浏览器里报错：\n${r.errors.map((e) => `- ${e}`).join('\n')}`,
          ];
        }
        return [];
      })
      .join('\n');
  }
}

/** 学习者在页面上做的操作写给模型时的开头：没认出是哪块写“页面”，认出了写块名。 */
function onWhat(component: string): string {
  return component === '页面' ? '（在页面上）' : `（在块 ${component} 上）`;
}
