// 设置 → 外观（照 T3 Code 手机 App 的外观页）：上面一段示例字，下面文字大小的滑杆（14–22px，标准手机 18、宽屏 16），再下面深浅色。
// 字号改的是整个界面（按 rem 一起缩放），学习页的页面也跟着变；只存在这台浏览器里。
import type { CSSProperties, ReactNode } from 'react';
import { CaseSensitiveIcon, SunMoonIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TEXT_SIZES, normalTextSize, useTextSize } from '../../text-size.ts';
import { useTheme, type Theme } from '../../theme.ts';
import { W } from '../../wording.ts';
import { TopBar } from '../top-bar.tsx';

const M = W.mobile.appearance;
const S = W.sidebar;
const THEMES: Theme[] = ['system', 'light', 'dark'];

export function sizeLabel(px: number): string {
  return px === normalTextSize() ? M.normal : `${String(px)} px`;
}

export function AppearancePage(props: { onSettings: () => void }) {
  const [size, setSize] = useTextSize();
  const fill = ((size - TEXT_SIZES.min) / (TEXT_SIZES.max - TEXT_SIZES.min)) * 100;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="appearance-page">
      <TopBar
        crumbs={[{ label: W.mobile.settings.title, onClick: props.onSettings }, { label: M.title }]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(var(--safe-bottom),1.5rem)]">
        <div className="mx-auto w-full max-w-xl">
          <Group label={M.text}>
            <div className="px-4 py-4">
              <p className="text-foreground text-base">{M.sample}</p>
              <p className="text-muted-foreground mt-1 text-sm">{M.sampleHint}</p>
            </div>
            <div className="px-4 pt-3 pb-4">
              <div className="flex items-center gap-3.5">
                <CaseSensitiveIcon className="text-foreground/80 size-6 shrink-0" />
                <span className="flex-1 text-[1.0625rem]">{M.size}</span>
                <span
                  className="text-muted-foreground text-[0.9375rem] tabular-nums"
                  data-testid="text-size-value"
                >
                  {sizeLabel(size)}
                </span>
              </div>
              <div className="mt-3 flex items-center gap-3">
                <span aria-hidden="true" className="text-muted-foreground text-sm">
                  A
                </span>
                <input
                  type="range"
                  className="m-range flex-1"
                  aria-label={M.size}
                  data-testid="text-size"
                  min={TEXT_SIZES.min}
                  max={TEXT_SIZES.max}
                  step={1}
                  value={size}
                  style={{ '--fill': `${String(fill)}%` } as CSSProperties}
                  onChange={(e) => setSize(Number(e.currentTarget.value))}
                />
                <span aria-hidden="true" className="text-muted-foreground text-xl">
                  A
                </span>
              </div>
              {size !== normalTextSize() && (
                <button
                  type="button"
                  className="text-primary mt-2 text-sm"
                  onClick={() => setSize(normalTextSize())}
                >
                  {M.reset}
                </button>
              )}
            </div>
          </Group>
          <Group label={M.theme}>
            <ThemeChoice />
          </Group>
        </div>
      </div>
    </div>
  );
}

/** 跟系统 / 浅色 / 深色三选一（分段按钮）。 */
export function ThemeChoice() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="flex items-center gap-3.5 px-4 py-2.5">
      <SunMoonIcon className="text-foreground/80 size-5.5 shrink-0" />
      <div
        role="radiogroup"
        aria-label={S.theme}
        data-testid="mobile-theme"
        className="bg-foreground/[0.06] ms-auto flex flex-1 rounded-full p-0.5 dark:bg-white/[0.06]"
      >
        {THEMES.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={theme === t}
            className={cn(
              'h-9 flex-1 rounded-full text-[0.9375rem] transition-colors',
              theme === t
                ? 'bg-card text-foreground shadow-sm dark:bg-white/12'
                : 'text-muted-foreground',
            )}
            onClick={() => setTheme(t)}
          >
            {S.themes[t]}
          </button>
        ))}
      </div>
    </div>
  );
}

function Group(props: { label: string; children: ReactNode }) {
  return (
    <section className="pt-5">
      <h2 className="text-muted-foreground px-4 pb-2 text-sm">{props.label}</h2>
      <div className="m-group divide-border/70 flex flex-col divide-y overflow-hidden">
        {props.children}
      </div>
    </section>
  );
}
