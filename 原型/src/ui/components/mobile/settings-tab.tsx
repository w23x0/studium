// 手机版的“设置”标签（照 T3 Code 手机 App 的设置页）：成组的行，每行图标、名字、现在的值、箭头。
// 内容与宽屏左栏底部的设置菜单相同：内核与连接、外观与语言、MinerU 密钥；用量单独是一个标签。
import { useState, type ReactNode } from 'react';
import { ChevronRightIcon, CpuIcon, GlobeIcon, KeyRoundIcon, SunMoonIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme, type Theme } from '../../theme.ts';
import { W } from '../../wording.ts';
import { ModelSettingsDialog } from '../model/settings.tsx';
import { useMineru } from '../sidebar/account-menu.tsx';
import { LargeTitle } from './mobile-header.tsx';

const M = W.mobile.settings;
const S = W.sidebar;
const THEMES: Theme[] = ['system', 'light', 'dark'];

/** 已经从主屏幕的图标打开（像 App 一样全屏）。 */
function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

export function SettingsTab() {
  const [engineOpen, setEngineOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [mineru, editMineru] = useMineru();
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mobile-settings">
      <LargeTitle title={M.title} />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(var(--tabbar-height)+max(var(--safe-bottom),0.75rem)+1.5rem)]">
        <Group label={M.model}>
          <Row icon={<CpuIcon />} label={M.engine} onClick={() => setEngineOpen(true)} />
        </Group>
        <Group label={M.general}>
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
          <Row icon={<GlobeIcon />} label={S.language} value={S.chinese} />
        </Group>
        <Group label={M.materials}>
          <Row
            icon={<KeyRoundIcon />}
            label={S.mineru}
            value={mineru === undefined ? undefined : mineru ? S.mineruSet : S.mineruUnset}
            onClick={editMineru}
          />
        </Group>
        {!standalone() && (
          <p className="text-muted-foreground px-2 pt-6 text-center text-xs">{M.homeScreen}</p>
        )}
      </div>
      {engineOpen && <ModelSettingsDialog onClose={() => setEngineOpen(false)} />}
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

function Row(props: {
  icon: ReactNode;
  label: string;
  value?: string | undefined;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="text-foreground/80 shrink-0 [&_svg]:size-5.5">{props.icon}</span>
      <span className="min-w-0 flex-1 truncate text-[1.0625rem]">{props.label}</span>
      {props.value !== undefined && (
        <span className="text-muted-foreground shrink-0 text-[0.9375rem]">{props.value}</span>
      )}
      {props.onClick !== undefined && (
        <ChevronRightIcon className="text-muted-foreground/60 size-5 shrink-0" />
      )}
    </>
  );
  const cls = 'flex h-14 w-full items-center gap-3.5 px-4 text-left';
  return props.onClick !== undefined ? (
    <button type="button" className={cn(cls, 'active:bg-foreground/5')} onClick={props.onClick}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
