// 启动核心：npm start（先构建界面）或 npm run dev。
// 环境变量：STUDIUM_CLAUDE_MODEL · STUDIUM_PROFILES · STUDIUM_DATA · STUDIUM_PORT · STUDIUM_TOKEN
// · STUDIUM_PUBLIC_HOSTS · STUDIUM_FORK_RESUME_BEFORE · STUDIUM_TIDY_COOLDOWN_MS
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { ModelSettings } from './model/settings.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function savedToken(dataRoot: string): string {
  const file = join(dataRoot, 'token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const fresh = randomBytes(24).toString('hex');
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(file, `${fresh}\n`, { mode: 0o600 });
  return fresh;
}

const distDir = resolve(process.env.STUDIUM_DIST ?? join(root, 'dist'));
const uiDir = join(distDir, 'ui');
const dataRoot = resolve(process.env.STUDIUM_DATA ?? join(root, 'var'));
const token = process.env.STUDIUM_TOKEN ?? savedToken(dataRoot);
const app = await createApp({
  dataRoot,
  model: (r) => new ModelSettings(r),
  token,
  port: Number(process.env.STUDIUM_PORT ?? 4317),
  publicHosts: (process.env.STUDIUM_PUBLIC_HOSTS ?? '').split(','),
  ...(existsSync(uiDir) ? { uiDir } : {}),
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
