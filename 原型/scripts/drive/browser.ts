// 陪跑浏览器：没有人开着学习页时，学习对话改页面后等不到浏览器回话，工具结果只能报告尚未确认显示，页面加载报错也查不出来，
// 和真用不一样。这里用无头浏览器替学习者开着：每个标准学习环境的学习对话一开（或开始跑）就开一个标签页进那个对话，
// 界面照常把页面改动交给小窗、把加载结果报回核心。只开着看，不点不说。
// 浏览器用本机 Playwright 缓存里的 chromium（同 scripts/screenshot.mjs）。
import { chromium, type Page } from 'playwright-core';
import type { ServerEvent } from '../../src/shared/protocol.ts';
import { DriveError, type Client } from './client.ts';

/** 最多同时开几个标签页（多了按最久没动静的关）。 */
const MAX_TABS = 6;

export async function runBrowser(client: Client): Promise<void> {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tabs = new Map<string, { page: Page; last: number }>();
  /** 已经判断过的会话：真 = 标准学习环境的学习对话。 */
  const known = new Map<string, boolean>();
  const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);

  const isEnvLoop = async (id: string): Promise<boolean> => {
    const k = known.get(id);
    if (k !== undefined) return k;
    const s = (await client.sessions()).find((x) => x.sessionId === id);
    let env = false;
    if (s?.kind === 'loop') {
      try {
        await client.page(id);
        env = true;
      } catch (e) {
        if (!(e instanceof DriveError && e.status === 400)) throw e;
      }
    }
    known.set(id, env);
    return env;
  };

  const open = async (id: string): Promise<void> => {
    const tab = tabs.get(id);
    if (tab !== undefined) {
      tab.last = Date.now();
      return;
    }
    if (!(await isEnvLoop(id))) return;
    if (tabs.size >= MAX_TABS) {
      const oldest = [...tabs].sort((a, b) => a[1].last - b[1].last)[0];
      if (oldest !== undefined) {
        tabs.delete(oldest[0]);
        await oldest[1].page.close();
        log(`关掉 ${oldest[0]}`);
      }
    }
    const page = await ctx.newPage();
    page.on('pageerror', (err) => log(`${id} 界面报错：${err.message}`));
    tabs.set(id, { page, last: Date.now() });
    await page.goto(client.uiUrl(await client.projectOf(id), id), { waitUntil: 'load' });
    log(`开着 ${id}`);
  };

  const onEvent = async (e: ServerEvent): Promise<void> => {
    if (e.type === 'record' && e.record.type === 'session_opened') {
      const r = e.record;
      known.set(r.sessionId, r.kind === 'loop' && (r.page === 'env' || r.page === 'blocks'));
      if (known.get(r.sessionId) === true) await open(r.sessionId);
      return;
    }
    if (e.type === 'running' && e.running) await open(e.sessionId);
    else if (
      e.type === 'record' &&
      (e.record.type === 'page_change' || e.record.type === 'page_ops')
    )
      await open(e.sessionId);
  };

  // 起来时正在跑的学习对话先开上
  for (const s of await client.sessions()) {
    if (s.kind !== 'loop') continue;
    const { running } = await client.records(s.sessionId, Number.MAX_SAFE_INTEGER);
    if (running) await open(s.sessionId);
  }

  let misses = 0;
  const stop = new AbortController();
  // 方法而不是直接读字段：循环条件判过之后，类型检查会把 aborted 当成一直是假
  const stopped = () => stop.signal.aborted;
  const quit = () => {
    stop.abort();
    void browser.close().then(() => process.exit(0));
  };
  process.once('SIGTERM', quit);
  process.once('SIGINT', quit);
  log(`陪跑浏览器已起，连 ${client.url}`);
  while (!stopped()) {
    try {
      const body = await client.events(stop.signal);
      misses = 0;
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let cut = buf.indexOf('\n\n');
        while (cut !== -1) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          cut = buf.indexOf('\n\n');
          const data = frame
            .split('\n')
            .filter((l) => l.startsWith('data: '))
            .map((l) => l.slice(6))
            .join('\n');
          if (data === '') continue;
          await onEvent(JSON.parse(data) as ServerEvent).catch((err: unknown) => {
            log(`处理事件出错：${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }
    } catch (err) {
      if (stopped()) break;
      log(`事件流断了：${err instanceof Error ? err.message : String(err)}`);
    }
    // 核心一直连不上（关了）就退出
    if (++misses > 30) {
      log('核心连不上已超过一分钟，退出');
      quit();
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
