// 手机版推进来的页面顶上一条（照 T3 Code 手机 App 的对话页）：左边圆形返回，中间标题与一行小字（所在项目，点了回项目对话），
// 右边这一页的按钮收在一颗胶囊里。页面内容从它下面滚过时透出一点（模糊底，不是 iOS 的液态玻璃）。
import type { ReactNode } from 'react';
import { ChevronLeftIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { W } from '../../wording.ts';

export function MobileHeader(props: {
  title: string;
  subtitle?: string | undefined;
  onSubtitle?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
  right?: ReactNode;
  titleTestId?: string | undefined;
  subtitleTestId?: string | undefined;
  className?: string;
}) {
  return (
    <header
      data-testid="mobile-header"
      className={cn(
        'bg-background/85 relative z-20 flex shrink-0 items-center gap-2.5 px-3 pt-[calc(var(--safe-top)+0.5rem)] pb-2 backdrop-blur-md',
        props.className,
      )}
    >
      {props.onBack !== undefined && (
        <RoundButton label={W.mobile.back} testId="mobile-back" onClick={props.onBack}>
          <ChevronLeftIcon className="size-5.5 -translate-x-px" />
        </RoundButton>
      )}
      <div className={cn('flex min-w-0 flex-1 flex-col', props.onBack === undefined && 'ps-1')}>
        <h1
          data-testid={props.titleTestId}
          className="text-foreground truncate text-[1.0625rem] leading-6 font-semibold tracking-tight"
        >
          {props.title}
        </h1>
        {props.subtitle !== undefined &&
          props.subtitle !== '' &&
          (props.onSubtitle !== undefined ? (
            <button
              type="button"
              data-testid={props.subtitleTestId}
              className="text-muted-foreground active:text-foreground -mt-px self-start truncate text-left text-[0.8125rem] leading-5"
              onClick={props.onSubtitle}
            >
              {props.subtitle}
            </button>
          ) : (
            <span className="text-muted-foreground -mt-px truncate text-[0.8125rem] leading-5">
              {props.subtitle}
            </span>
          ))}
      </div>
      {props.right !== undefined && <Pill>{props.right}</Pill>}
    </header>
  );
}

/** 圆形的单个按钮（返回、搜索、关闭）。 */
export function RoundButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      data-testid={props.testId}
      className={cn(
        'm-float text-foreground flex size-11 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 [&_svg]:size-5',
        props.className,
      )}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** 几颗图标按钮收在一颗胶囊里（里面的按钮各自 44px 宽）。 */
export function Pill(props: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'm-float flex h-11 shrink-0 items-center rounded-full px-1 [&_button]:h-10 [&_button]:min-w-10 [&_button]:rounded-full [&_svg]:size-5',
        props.className,
      )}
    >
      {props.children}
    </div>
  );
}

/** 标签页本身（对话、用量、设置）的大标题，右边可放圆形按钮。 */
export function LargeTitle(props: { title: string; right?: ReactNode; children?: ReactNode }) {
  return (
    <header className="bg-background/85 relative z-20 shrink-0 px-4 pt-[calc(var(--safe-top)+0.75rem)] pb-2 backdrop-blur-md">
      <div className="flex min-h-11 items-center gap-2">
        <h1 className="text-foreground min-w-0 flex-1 truncate text-[1.625rem] leading-8 font-semibold tracking-tight">
          {props.title}
        </h1>
        {props.right}
      </div>
      {props.children}
    </header>
  );
}
