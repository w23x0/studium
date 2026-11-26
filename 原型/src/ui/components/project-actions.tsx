// 标题栏右边的项目按钮：资料、项目说明（原来是项目里的一排标签，T3 Code 的标题栏右侧放这类入口）。
// 当前在哪一页就把那颗按钮标成按下。
import { FilesIcon, SlidersHorizontalIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Route } from '../route.ts';

export function ProjectActions(props: {
  projectId: string;
  page: Route['page'] | undefined;
  onGo: (route: Route) => void;
}) {
  const items = [
    { key: 'materials', title: '资料', icon: FilesIcon },
    { key: 'instructions', title: '项目说明', icon: SlidersHorizontalIcon },
  ] as const;
  return (
    <>
      {items.map(({ key, title, icon: Icon }) => {
        const on = props.page === key;
        return (
          <Button
            key={key}
            variant="ghost-muted"
            size="sm"
            data-testid={`project-nav-${key}`}
            aria-current={on ? 'page' : undefined}
            aria-label={title}
            className={cn('px-2', on && 'bg-accent text-foreground')}
            onClick={() =>
              props.onGo(
                on
                  ? { page: 'chat', projectId: props.projectId, current: props.projectId }
                  : { page: key, projectId: props.projectId },
              )
            }
          >
            <Icon />
            <span className="hidden sm:inline">{title}</span>
          </Button>
        );
      })}
    </>
  );
}
