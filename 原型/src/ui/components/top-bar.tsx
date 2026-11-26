// 每页顶上一条（照 T3 Code 的工作区标题栏，高 52px）：左边面包屑（项目 / 当前），右边是这一页的按钮。
// 左栏收起时，最左边多一个打开左栏的按钮。手机版换成 MobileHeader：最后一段作标题，第一段作下面那行小字，左边圆形返回。
import { Fragment, type ReactNode } from 'react';
import { PanelLeftIcon } from 'lucide-react';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { cn } from '@/lib/utils';
import { useLayout } from '../layout.ts';
import { W } from '../wording.ts';
import { MobileHeader } from './mobile/mobile-header.tsx';

export interface Crumb {
  label: string;
  /** 不给 = 当前页（不可点）。 */
  onClick?: () => void;
  testId?: string;
}

export function TopBar(props: { crumbs: Crumb[]; right?: ReactNode; className?: string }) {
  const layout = useLayout();
  if (layout.narrow) {
    const last = props.crumbs.at(-1);
    const first = props.crumbs.length > 1 ? props.crumbs[0] : undefined;
    return (
      <MobileHeader
        title={last?.label ?? ''}
        titleTestId={last?.testId}
        subtitle={first?.label}
        subtitleTestId={first?.testId}
        onSubtitle={first?.onClick}
        onBack={layout.back}
        right={props.right}
        {...(props.className !== undefined ? { className: props.className } : {})}
      />
    );
  }
  return (
    <header
      className={cn(
        'flex h-(--topbar-height) shrink-0 items-center gap-2 ps-(--gutter) pe-(--gutter)',
        props.className,
      )}
    >
      {!layout.sidebarVisible && (
        <TooltipIconButton
          tooltip={W.sidebar.expand}
          data-testid="open-nav"
          className="-ms-1"
          onClick={layout.openNav}
        >
          <PanelLeftIcon />
        </TooltipIconButton>
      )}
      <nav aria-label={W.whereAmI} className="min-w-0 flex-1">
        <ol className="m-0 flex min-w-0 list-none items-center gap-2 p-0 text-sm sm:gap-2.5">
          {props.crumbs.map((c, i) => (
            <Fragment key={`${String(i)}:${c.label}`}>
              {i > 0 && (
                <li aria-hidden="true" className="text-muted-foreground/50 shrink-0">
                  /
                </li>
              )}
              <li className={cn('min-w-0', i === props.crumbs.length - 1 ? 'flex-1' : 'shrink')}>
                {c.onClick !== undefined ? (
                  <button
                    type="button"
                    data-testid={c.testId}
                    className="text-muted-foreground hover:text-foreground block max-w-[16rem] truncate rounded-sm transition-colors"
                    onClick={c.onClick}
                  >
                    {c.label}
                  </button>
                ) : (
                  <h1
                    data-testid={c.testId}
                    className="text-foreground truncate text-sm font-medium"
                  >
                    {c.label}
                  </h1>
                )}
              </li>
            </Fragment>
          ))}
        </ol>
      </nav>
      {props.right !== undefined && (
        <div className="flex shrink-0 items-center gap-1">{props.right}</div>
      )}
    </header>
  );
}
