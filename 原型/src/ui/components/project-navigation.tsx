import {
  ArrowLeftIcon,
  BookOpenIcon,
  FilesIcon,
  MessageCircleIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Route } from '../route.ts';

export function ProjectNavigation(props: {
  projectId: string;
  route: Route;
  onGo: (route: Route) => void;
  returnTo?: { id: string; title: string } | undefined;
}) {
  const p = props.projectId;
  const active =
    props.route.page === 'chat'
      ? props.route.current === p
        ? 'chat'
        : 'threads'
      : props.route.page;
  const items = [
    {
      key: 'chat',
      title: '项目对话',
      icon: MessageCircleIcon,
      route: { page: 'chat', projectId: p, current: p },
    },
    {
      key: 'threads',
      title: '讨论串',
      icon: BookOpenIcon,
      route: { page: 'threads', projectId: p },
    },
    {
      key: 'materials',
      title: '资料',
      icon: FilesIcon,
      route: { page: 'materials', projectId: p },
    },
    {
      key: 'instructions',
      title: '项目说明',
      icon: SlidersHorizontalIcon,
      route: { page: 'instructions', projectId: p },
    },
  ] as const;
  return (
    <div className="shrink-0 border-b px-3 md:px-5">
      <nav aria-label="项目导航" className="flex items-center gap-1 overflow-x-auto">
        {items.map(({ key, title, icon: Icon, route }) => (
          <button
            key={key}
            type="button"
            data-testid={`project-nav-${key}`}
            aria-current={active === key ? 'page' : undefined}
            onClick={() => props.onGo(route)}
            className={cn(
              'flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-3 text-sm transition-colors md:px-3',
              active === key
                ? 'border-primary text-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground border-transparent',
            )}
          >
            <Icon className="hidden size-3.5 sm:block" />
            {title}
          </button>
        ))}
        {props.route.page !== 'chat' && props.returnTo && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground ms-auto hidden max-w-60 items-center gap-1.5 truncate px-2 text-xs lg:flex"
            onClick={() =>
              props.onGo({ page: 'chat', projectId: p, current: props.returnTo?.id ?? p })
            }
          >
            <ArrowLeftIcon className="size-3.5 shrink-0" />
            <span className="truncate">返回 {props.returnTo.title}</span>
          </button>
        )}
      </nav>
      {props.route.page !== 'chat' && props.returnTo && (
        <button
          type="button"
          className="text-muted-foreground flex max-w-full items-center gap-1.5 py-2 text-xs lg:hidden"
          onClick={() =>
            props.onGo({ page: 'chat', projectId: p, current: props.returnTo?.id ?? p })
          }
        >
          <ArrowLeftIcon className="size-3.5 shrink-0" />
          <span className="truncate">返回 {props.returnTo.title}</span>
        </button>
      )}
    </div>
  );
}
