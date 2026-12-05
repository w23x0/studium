// 按指纹的存放处（`docs/设计/实现选型.md`「呈现内容与版本存储」）：同样内容只存一份，正本里只记指纹，这里不记“第几版”。
// 块页面的块内容与辅助文件都存 `文件/`（按字节，文字图片都行）。
// 存在 `<数据>/screens/<学习 id>/`，不在任何沙盒、监视或自动快照的范围里；第一版不回收。
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSessionId } from '../log/data-dir.ts';
import { isNotFound } from '../log/session-log.ts';

export class PageStore {
  constructor(private readonly root: string) {}

  private dir(loopId: string): string {
    if (!isSessionId(loopId)) throw new Error(`不是会话编号：${loopId}`);
    return join(this.root, loopId, '文件');
  }

  /** 存一个页面文件或块的内容，返回字节指纹。 */
  async putFile(loopId: string, bytes: Buffer): Promise<string> {
    const hash = createHash('sha256').update(bytes).digest('hex');
    await writeOnce(join(this.dir(loopId), hash), bytes);
    return hash;
  }

  async file(loopId: string, hash: string): Promise<Buffer> {
    return readFile(join(this.dir(loopId), checkHash(hash)));
  }
}

export function fingerprint(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function checkHash(hash: string): string {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`不是内容指纹：${hash}`);
  return hash;
}

/** 按指纹存的文件内容永远不变：已有就不写；没有就先写临时文件再改名（不留半个文件）。 */
async function writeOnce(path: string, text: string | Buffer): Promise<void> {
  try {
    await readFile(path);
    return;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  await mkdir(join(path, '..'), { recursive: true });
  const tmp = `${path}.${String(process.pid)}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, path);
}
