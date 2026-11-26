// 手机版的“用量”标签（照 T3 Code 手机 App 的 Limits）：额度每个窗口一张卡（剩多少、多久后重置、一条进度），
// 下面是某个项目的用量（默认最近活动的项目，可换），内容与宽屏的使用情况面板相同。
import { useState } from 'react';
import { ChevronDownIcon, RotateCwIcon } from 'lucide-react';
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { ProjectSummary } from '../../../shared/protocol.ts';
import { localMinute } from '../../../shared/time.ts';
import type { QuotaWindow } from '../../../shared/usage.ts';
import { W } from '../../wording.ts';
import { useQuota } from '../usage/quota.tsx';
import { ProjectUsage } from '../usage/usage-panel.tsx';
import { LargeTitle } from './mobile-header.tsx';

const M = W.mobile.usage;
const U = W.usage;

/** 离重置还有多久：“3 小时 23 分”“3 天 13 小时”“12 分”。 */
export function untilText(at: string, now = Date.now()): string | undefined {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return undefined;
  const min = Math.max(0, Math.round((t - now) / 60_000));
  if (min < 60) return `${String(min)} 分`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${String(h)} 小时 ${String(min % 60)} 分`;
  return `${String(Math.floor(h / 24))} 天 ${String(h % 24)} 小时`;
}

export function UsageTab(props: {
  /** 最近活动的在前。 */
  projects: ProjectSummary[];
  onOpenChat: (id: string) => void;
}) {
  const quota = useQuota();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const project = props.projects.find((p) => p.mainSessionId === picked) ?? props.projects[0];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mobile-usage">
      <LargeTitle title={M.title} />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(var(--tabbar-height)+max(var(--safe-bottom),0.75rem)+1.5rem)]">
        {quota?.available !== false && (
          <section className="flex flex-col gap-3 pt-3">
            <h2 className="text-muted-foreground px-1 text-sm">{M.quota}</h2>
            {quota === undefined ? (
              <p className="text-muted-foreground px-1 text-sm">{U.quotaLoading}</p>
            ) : quota.windows.length === 0 ? (
              <p className="text-muted-foreground px-1 text-sm">{U.quotaNone}</p>
            ) : (
              quota.windows.map((w) => <QuotaCard key={w.key} w={w} />)
            )}
            {quota?.at !== undefined && (
              <p className="text-muted-foreground px-1 text-xs">
                {U.quotaAsOf(localMinute(quota.at))}
              </p>
            )}
          </section>
        )}

        <section className="flex flex-col gap-3 pt-7">
          <div className="flex items-center gap-2 px-1">
            <h2 className="text-muted-foreground text-sm">{M.project}</h2>
            {project !== undefined && (
              <Menu>
                <MenuTrigger
                  data-testid="usage-project"
                  className="m-float ms-auto flex h-8 max-w-[60%] min-w-0 items-center gap-1 rounded-full ps-3 pe-2 text-sm"
                >
                  <span className="truncate">{project.title || W.projectChat}</span>
                  <ChevronDownIcon className="text-muted-foreground size-4 shrink-0" />
                </MenuTrigger>
                <MenuContent align="end" side="bottom" className="max-w-[min(20rem,90vw)] min-w-48">
                  <MenuRadioGroup
                    value={project.mainSessionId}
                    onValueChange={(v) => setPicked(v as string)}
                  >
                    {props.projects.map((p) => (
                      <MenuRadioItem key={p.mainSessionId} value={p.mainSessionId}>
                        <span className="truncate">{p.title || W.projectChat}</span>
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuContent>
              </Menu>
            )}
          </div>
          {project === undefined ? (
            <p className="text-muted-foreground px-1 text-sm">{M.noProject}</p>
          ) : (
            <div className="m-group flex flex-col gap-5 p-4 text-sm">
              <ProjectUsage
                key={project.mainSessionId}
                projectId={project.mainSessionId}
                onOpen={props.onOpenChat}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function QuotaCard({ w }: { w: QuotaWindow }) {
  const used = Math.min(100, Math.max(0, w.percent));
  const left = 100 - used;
  const until = w.resetsAt !== undefined ? untilText(w.resetsAt) : undefined;
  return (
    <div data-testid="quota-card" className="m-group flex flex-col p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[0.9375rem] font-medium">{w.label}</span>
        <span className="text-muted-foreground text-xs tabular-nums">{U.quotaUsed(used)}</span>
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-[2.25rem] leading-none font-semibold tracking-tight tabular-nums">
          {String(Math.round(left))}%
        </span>
        <span className="text-muted-foreground text-[0.9375rem]">{M.left}</span>
      </div>
      {w.resetsAt !== undefined && (
        <p className="text-muted-foreground mt-2.5 flex items-center gap-1 text-[0.8125rem]">
          <RotateCwIcon className="size-3.5" />
          {until !== undefined ? M.resets(until) : M.resetAt(localMinute(w.resetsAt))}
        </p>
      )}
      <div className="bg-foreground/8 mt-3.5 h-2.5 overflow-hidden rounded-full">
        <div
          className={cn('h-full rounded-full', left < 15 ? 'bg-warning' : 'bg-primary')}
          style={{ width: `${String(left)}%` }}
        />
      </div>
    </div>
  );
}
