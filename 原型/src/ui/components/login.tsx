import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ACCESS_DENIED, checkAccessToken, hasAccessToken, saveAccessToken } from '../api.ts';

/** 验证通过才挂载应用，避免未登录时加载项目、资料与事件连接。 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'checking' | 'login' | 'ready'>(
    hasAccessToken() ? 'checking' : 'login',
  );
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const expired = () => {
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
          setState('login');
          setError('暂时连不上服务，请稍后重试。');
        });
    }
    return () => {
      controller.abort();
      window.removeEventListener(ACCESS_DENIED, expired);
    };
  }, []);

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
  return (
    <main className="bg-background flex min-h-dvh items-center justify-center px-6 py-12">
      <section className="w-full max-w-sm">
        <p className="font-serif text-3xl">Studium</p>
        {state === 'checking' ? (
          <p role="status" className="text-muted-foreground mt-4 text-sm">
            正在登录…
          </p>
        ) : (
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
                className="bg-card focus:border-ring rounded-xl border px-3 py-3 outline-none"
              />
            </label>
            <p id="login-help" className="text-muted-foreground text-xs leading-relaxed">
              登录后会记住这台设备，下次直接打开即可。
            </p>
            <p id="login-error" role="alert" className="text-destructive text-sm">
              {error}
            </p>
            <Button type="submit" size="lg" disabled={busy || input.trim() === ''}>
              {busy ? '正在登录…' : '登录'}
            </Button>
          </form>
        )}
      </section>
    </main>
  );
}
