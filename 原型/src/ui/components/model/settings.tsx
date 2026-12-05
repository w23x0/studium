import { ConnectionForm } from './connection-form.tsx';
import { useState } from 'react';
import { api } from '../../api.ts';
import type { EngineSettings } from '../../../shared/model-settings.ts';
import { Modal } from '../input/modal.tsx';
import { useModelSettings } from './use-model-settings.ts';

const buttonClass = 'rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50';

export function ModelSettingsDialog({ onClose }: { onClose: () => void }) {
  const { data, error, reload } = useModelSettings<EngineSettings>(api.modelSettings);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [showClaudeLogin, setShowClaudeLogin] = useState(false);
  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setActionError('');
    try {
      await operation();
      await reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal label="模型连接" onClose={onClose} className="w-full max-w-lg">
      <h2 className="mb-5 pr-6 text-lg font-medium">模型连接</h2>
      {data === undefined ? (
        <p>{error || '正在读取设置…'}</p>
      ) : (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Claude Agent SDK</h3>
          <ConnectionForm
            key={data.connection.revision}
            value={data.connection}
            busy={busy}
            onSave={(input) => act(() => api.setConnection(input))}
          />
          <div hidden={data.connection.mode === 'api'} className="flex flex-col gap-2">
            <p className="text-muted-foreground text-sm">
              {data.account.error ? '状态读取失败' : data.account.loggedIn ? '已登录' : '未登录'}
              {data.account.label ? ` · ${data.account.label}` : ''}
            </p>
            {data.account.error && (
              <p role="alert" className="text-destructive-foreground text-xs">
                {data.account.error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                className={buttonClass}
                disabled={busy}
                onClick={() => setShowClaudeLogin(true)}
              >
                {data.account.loggedIn ? '更换登录' : '登录'}
              </button>
              {data.account.loggedIn && (
                <button
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void act(() => api.accountAction('logout'))}
                >
                  退出登录
                </button>
              )}
            </div>
            {showClaudeLogin && (
              <div className="bg-muted rounded-lg p-3 text-sm">
                <p>在运行 Studium 的电脑终端执行：</p>
                <code className="my-2 block select-all">claude auth login</code>
                <p>按提示完成登录后，点击下方“刷新连接状态”。</p>
              </div>
            )}
          </div>
        </section>
      )}
      {(actionError || (data !== undefined && error)) && (
        <p role="alert" className="text-destructive-foreground mt-3 text-sm">
          {actionError || error}
        </p>
      )}
      <button className={`${buttonClass} mt-5`} disabled={busy} onClick={() => void reload()}>
        刷新连接状态
      </button>
    </Modal>
  );
}
