// Claude CLI 登录状态查询与登出。
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AccountState } from '../../shared/model-settings.ts';

export function claudeAuth(action: 'status' | 'logout'): Promise<AccountState> {
  return new Promise((resolve, reject) => {
    execFile(
      'claude',
      ['auth', action, ...(action === 'status' ? ['--json'] : [])],
      { timeout: 15_000, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (action === 'logout') {
          if (error !== null) reject(new Error('Claude 退出登录失败', { cause: error }));
          else resolve({ loggedIn: false });
          return;
        }
        // 未登录的 CLI 可以以非零状态退出，仍以结构化的 loggedIn 字段为准。
        try {
          const a = z
            .object({
              loggedIn: z.boolean(),
              email: z.string().nullish(),
              authMethod: z.string().nullish(),
            })
            .parse(JSON.parse(stdout) as unknown);
          resolve({
            loggedIn: a.loggedIn,
            label: [a.email, a.authMethod].filter(Boolean).join(' · '),
          });
        } catch (parseError) {
          reject(new Error('无法读取 Claude 登录状态', { cause: error ?? parseError }));
        }
      },
    );
  });
}
