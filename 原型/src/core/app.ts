// 组装核心：数据目录锁 → 派生索引 → 知识层 → Studium + Hub → 本地服务。
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub } from './hub.ts';
import { startServer, type RunningServer } from './http/server.ts';
import { DerivedIndex } from './index/derived-index.ts';
import { Materials } from './knowledge/materials.ts';
import { DataDir, upgradeDataDir } from './log/data-dir.ts';
import { ModelSettings } from './model/settings.ts';
import type { ModelAdapter } from './model/port.ts';
import { SidebarStore } from './sidebar.ts';
import { Sources } from './sources.ts';
import { Studium } from './studium.ts';

const here = dirname(fileURLToPath(import.meta.url));

export interface AppOptions {
  dataRoot: string;
  model: ModelAdapter | ((dataRoot: string) => ModelAdapter);
  token: string;
  port: number;
  publicHosts?: string[];
  uiDir?: string;
  /** 数据是拷来的副本：这之前的续接凭据接上时分叉（Hub 同名项）。 */
  forkResumeBefore?: string;
}

export interface App {
  server: RunningServer;
  hub: Hub;
  studium: Studium;
  dataDir: DataDir;
  close(): Promise<void>;
}

export async function loadPrompts(): Promise<{ loop: string; import: string }> {
  const [loop, imp] = await Promise.all([
    readFile(join(here, 'prompts/loop.md'), 'utf8'),
    readFile(join(here, 'prompts/import.md'), 'utf8'),
  ]);
  return { loop, import: imp };
}

export async function createApp(opts: AppOptions): Promise<App> {
  const dataDir = await DataDir.acquire(opts.dataRoot);
  try {
    await upgradeDataDir(dataDir.root);
  } catch (err) {
    await dataDir.release();
    throw err;
  }
  const index = await DerivedIndex.open(join(dataDir.root, 'index.sqlite'), dataDir);
  const materials = new Materials({
    root: join(dataDir.root, '资料'),
    pdfTool: join(here, '../../../书库处理'),
  });
  const interrupted = await materials.recoverInterrupted();
  if (interrupted.length > 0) {
    console.log(`上次处理被重启打断、已标失败（可重试）的资料：${interrupted.join('、')}`);
  }
  const sidebar = await SidebarStore.load(join(dataDir.root, 'ui', 'sidebar.jsonl'));
  const sources = new Sources(materials);
  const studium = new Studium({
    prompts: await loadPrompts(),
    memoryPrompt: await readFile(join(here, 'prompts/memory.md'), 'utf8'),
    materials,
    sources,
    dataDir: dataDir.root,
    pinnedSessionIds: () =>
      new Set(
        sidebar
          .view()
          .pinned.filter((p) => p.kind === 'session')
          .map((p) => p.id),
      ),
  });
  const model = typeof opts.model === 'function' ? opts.model(dataDir.root) : opts.model;
  const hub = new Hub({
    dataDir,
    index,
    model,
    kinds: studium.kind,
    onLearnerInput: (sessionId) => studium.tidier.abortIfRunning(sessionId),
    ...(opts.forkResumeBefore !== undefined ? { forkResumeBefore: opts.forkResumeBefore } : {}),
  });
  if (model instanceof ModelSettings) {
    model.onChange = () => hub.broadcast({ type: 'model_settings', sessionId: '' });
  }
  studium.attach(hub);
  await studium.start();

  const server = await startServer({
    hub,
    ...(model instanceof ModelSettings ? { models: model } : {}),
    sidebar,
    sources,
    studium,
    token: opts.token,
    port: opts.port,
    ...(opts.publicHosts !== undefined ? { publicHosts: opts.publicHosts } : {}),
    ...(opts.uiDir !== undefined ? { uiDir: opts.uiDir } : {}),
  });
  return {
    server,
    hub,
    studium,
    dataDir,
    close: async () => {
      await server.close();
      await studium.stopTidying();
      await studium.settled();
      await hub.close();
      await studium.closeMemory();
      if (model instanceof ModelSettings) await model.close();
      index.close();
      await dataDir.release();
    },
  };
}
