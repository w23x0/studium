// 手机版底部的标签栏（照 T3 Code 手机 App）：一颗浮着的胶囊，里面三个标签（对话、用量、设置），只放图标；
// 在“对话”标签时右边另有一颗圆形的新建项目。只在三个标签页本身显示，进了对话就收起。
import { BarChart3Icon, MessageSquareTextIcon, SettingsIcon, SquarePenIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { W } from '../../wording.ts';

const M = W.mobile;

export type MobileTab = 'projects' | 'usage' | 'settings';

const TABS: { key: MobileTab; label: string; icon: typeof SettingsIcon }[] = [
  { key: 'projects', label: M.tabs.chats, icon: MessageSquareTextIcon },
  { key: 'usage', label: M.tabs.usage, icon: BarChart3Icon },
  { key: 'settings', label: M.tabs.settings, icon: SettingsIcon },
];

export function TabBar(props: {
  active: MobileTab;
  onGo: (tab: MobileTab) => void;
  onCompose?: (() => void) | undefined;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex items-end justify-between gap-3 px-4 pb-[max(var(--safe-bottom),0.75rem)]">
      <nav
        aria-label={M.tabBar}
        data-testid="tab-bar"
        className="m-float pointer-events-auto flex h-(--tabbar-height) items-center gap-1 rounded-full p-1.5"
      >
        {TABS.map(({ key, label, icon: Icon }) => {
          const on = props.active === key;
          return (
            <button
              key={key}
              type="button"
              aria-label={label}
              aria-current={on ? 'page' : undefined}
              data-testid={`tab-${key}`}
              className={cn(
                'flex h-full w-[4.25rem] items-center justify-center rounded-full transition-colors',
                on
                  ? 'bg-foreground/[0.07] text-primary dark:bg-white/10'
                  : 'text-foreground/85 active:bg-accent',
              )}
              onClick={() => props.onGo(key)}
            >
              <Icon className="size-6" strokeWidth={on ? 2.1 : 1.75} />
            </button>
          );
        })}
      </nav>
      {props.onCompose !== undefined && (
        <button
          type="button"
          aria-label={M.newProject}
          data-testid="mobile-compose"
          className="m-float text-foreground pointer-events-auto flex size-(--tabbar-height) items-center justify-center rounded-full transition-transform active:scale-95"
          onClick={props.onCompose}
        >
          <SquarePenIcon className="size-6" />
        </button>
      )}
    </div>
  );
}
