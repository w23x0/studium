import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ACCESS_DENIED, checkAccessToken, hasAccessToken, saveAccessToken } from '../api.ts';

/** 验证通过才挂载应用，避免未登录时加载项目、资料与事件连接。 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'checking' | 'unreachable' | 'login' | 'ready'>(
    hasAccessToken() ? 'checking' : 'login',
  );
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showLoading, setShowLoading] = useState(false);

  useEffect(() => {
    if (state !== 'checking') return;
    // 已记住口令时通常很快就能打开；短请求不闪出登录卡片，也不人为延长等待。
    const timer = window.setTimeout(() => setShowLoading(true), 350);
    return () => window.clearTimeout(timer);
  }, [state, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const expired = () => {
      controller.abort();
      setState('login');
      setError('请重新输入访问口令。');
    };
    window.addEventListener(ACCESS_DENIED, expired);
    if (hasAccessToken()) {
      checkAccessToken(undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
        .then((ok) => {
          if (controller.signal.aborted) return;
          setState(ok ? 'ready' : 'login');
          if (!ok) setError('已保存的口令不可用，请重新输入。');
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          // 连不上不等于口令失效；保留口令，让使用者重试连接。
          setState('unreachable');
        });
    }
    return () => {
      controller.abort();
      window.removeEventListener(ACCESS_DENIED, expired);
    };
  }, [attempt]);

  const login = async () => {
    if (busy || input.trim() === '') return;
    setBusy(true);
    setError('');
    try {
      let candidate = input.trim();
      if (/^https?:\/\//i.test(candidate)) {
        candidate = new URL(candidate).searchParams.get('token')?.trim() ?? '';
        if (candidate === '') throw new Error('这个链接里没有口令，请输入口令或原来的访问链接。');
      }
      if (!(await checkAccessToken(candidate))) {
        setError('口令不对，请重试。');
        return;
      }
      saveAccessToken(candidate);
      setInput('');
      setState('ready');
    } catch (e) {
      setError(
        e instanceof TypeError
          ? '暂时连不上服务，请稍后重试。'
          : e instanceof Error
            ? e.message
            : '登录失败，请重试。',
      );
    } finally {
      setBusy(false);
    }
  };

  if (state === 'ready') return children;
  if (state === 'checking')
    return (
      <main className="bg-background flex min-h-dvh items-center justify-center" aria-busy="true">
        <p role="status" className={showLoading ? 'text-muted-foreground text-sm' : 'sr-only'}>
          正在打开学习空间…
        </p>
      </main>
    );
  if (state === 'unreachable')
    return (
      <main className="bg-background flex min-h-dvh items-center justify-center px-6 py-12">
        <section className="flex max-w-sm flex-col items-center gap-4 text-center">
          <p role="status">暂时连不上服务</p>
          <p className="text-muted-foreground text-sm">口令仍已保存，连接恢复后可继续。</p>
          <Button
            onClick={() => {
              setShowLoading(false);
              setState('checking');
              setAttempt((value) => value + 1);
            }}
          >
            重试连接
          </Button>
        </section>
      </main>
    );
  return (
    <main className="bg-background flex min-h-dvh items-center justify-center px-6 py-12">
      <section className="w-full max-w-sm">
        <p className="text-2xl font-semibold tracking-tight">Studium</p>
        <form
          className="mt-8 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void login();
          }}
        >
          <h1 className="text-lg font-medium">登录你的学习空间</h1>
          <label className="flex flex-col gap-2 text-sm">
            <span>访问口令</span>
            <input
              autoFocus
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="输入口令或粘贴原来的访问链接"
              aria-describedby="login-help login-error"
              aria-invalid={error !== ''}
              className="bg-card border-input focus:border-ring h-10 rounded-lg border px-3 outline-none"
            />
          </label>
          <p id="login-help" className="text-muted-foreground text-xs leading-relaxed">
            登录后会记住这台设备，下次直接打开即可。
          </p>
          <p id="login-error" role="alert" className="text-destructive-foreground text-sm">
            {error}
          </p>
          <Button type="submit" size="lg" disabled={busy || input.trim() === ''}>
            {busy ? '正在登录…' : '登录'}
          </Button>
        </form>
      </section>
    </main>
  );
}
