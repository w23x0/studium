// 启动核心：npm start（先构建界面）或 npm run dev。
// 环境变量：STUDIUM_MODEL_ADAPTER · STUDIUM_CLAUDE_MODEL · STUDIUM_CODEX_MODEL · STUDIUM_CODEX_BIN
// · STUDIUM_PROFILES · STUDIUM_DATA · STUDIUM_PORT · STUDIUM_TOKEN · STUDIUM_PUBLIC_HOSTS
// · STUDIUM_FORK_RESUME_BEFORE（驱动工具起副本时设：这个时刻之前的续接凭据接上时分叉，见 原型/驱动.md）
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { ModelSettings } from './model/settings.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// 口令存在数据目录里，重启不变：手机上的书签一直能用
function savedToken(dataRoot: string): string {
  const file = join(dataRoot, 'token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const fresh = randomBytes(24).toString('hex');
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(file, `${fresh}\n`, { mode: 0o600 });
  return fresh;
}

// 构建产物：正式服务用 dist/；驱动工具的副本各用自己的（STUDIUM_DIST），构建时不换掉正式服务正在送的文件
const distDir = resolve(process.env.STUDIUM_DIST ?? join(root, 'dist'));
const uiDir = join(distDir, 'ui');
// 页面底座（vite.runtime.config.ts 打的包）
const pageRuntimeDir = join(distDir, 'page-runtime');
const dataRoot = resolve(process.env.STUDIUM_DATA ?? join(root, 'var'));
const token = process.env.STUDIUM_TOKEN ?? savedToken(dataRoot);
const app = await createApp({
  dataRoot,
  model: (root) => new ModelSettings(root),
  token,
  port: Number(process.env.STUDIUM_PORT ?? 4317),
  publicHosts: (process.env.STUDIUM_PUBLIC_HOSTS ?? '').split(','),
  ...(existsSync(uiDir) ? { uiDir } : {}),
  pageRuntimeDir,
  ...(process.env.STUDIUM_FORK_RESUME_BEFORE !== undefined
    ? { forkResumeBefore: process.env.STUDIUM_FORK_RESUME_BEFORE }
    : {}),
});
console.log(`Studium 核心已启动（数据：${app.dataDir.root}）`);
console.log(`在浏览器打开：${app.server.url}/?token=${token}`);

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
