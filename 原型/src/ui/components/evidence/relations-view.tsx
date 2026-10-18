// 依据面板里的一页（开发者模式）：当前项目里学习之间的来龙去脉——每段从哪来、岔出去的、回来没有。
import { CornerDownRightIcon, InfoIcon } from 'lucide-react';
import type { LoopStatus } from '../../../shared/protocol.ts';
import { api } from '../../api.ts';
import { useLoad } from '../../hooks/use-load.ts';
import { useOpenSession } from '../../open-session.ts';
import { usePanel, useProject } from '../../panel.ts';
import { hasForks, relationRows } from '../../relations-model.ts';
import { W } from '../../wording.ts';
import { Badge, Loading } from './parts.tsx';

const STATUS_TONE: Record<LoopStatus, 'good' | 'warn' | 'accent'> = {
  closed: 'good',
  unclosed: 'warn',
  in_progress: 'accent',
};

export function RelationsView() {
  const projectId = useProject();
  const r = useLoad(`relations:${projectId ?? ''}`, () =>
    projectId !== undefined
      ? api.loopRelations(projectId)
      : Promise.resolve({ mainSessionId: '', relations: [] }),
  );
  const open = useOpenSession();
  const panel = usePanel();
  const relations = r.data?.relations ?? [];
  return (
    <section data-testid="loop-relations" className="flex flex-col gap-3">
      <h2 className="font-serif text-lg">{W.relations}</h2>
      <p className="text-muted-foreground text-xs">{W.relationsHint}</p>
      {r.data === undefined ? (
        <Loading error={r.error} />
      ) : !hasForks(relations) ? (
        <div className="text-muted-foreground text-sm">{W.relationsNone}</div>
      ) : (
        <ul className="bg-card flex flex-col rounded-xl border py-1 shadow-xs">
          {relationRows(relations).map(({ rel, depth, back }) => (
            <li
              key={rel.loopSessionId}
              className="hover:bg-accent/40 flex flex-wrap items-center gap-2 py-1.5 pe-2 text-sm"
              style={{ paddingInlineStart: `${String(0.75 + depth * 1.25)}rem` }}
            >
              {depth > 0 && <CornerDownRightIcon className="text-muted-foreground size-3.5" />}
              <button
                type="button"
                className="truncate text-left hover:underline"
                onClick={() => open(rel.loopSessionId)}
              >
                {rel.title}
              </button>
              <Badge tone={STATUS_TONE[rel.status]}>
                {rel.shelved === true
                  ? W.shelvedBadge
                  : rel.waitingFork !== undefined
                    ? W.waitingBadge
                    : W.status[rel.status]}
              </Badge>
              {back !== undefined && (
                <span className="text-muted-foreground text-xs">
                  {back.returned === undefined
                    ? W.forkOut
                    : back.returned.closed
                      ? W.forkBackDone
                      : W.forkBackNot}
                </span>
              )}
              {rel.origin.kind === 'resume' && (
                <span className="text-muted-foreground text-xs">
                  {W.resumeOfLine(
                    relations.find(
                      (x) =>
                        rel.origin.kind === 'resume' && x.loopSessionId === rel.origin.fromLoop,
                    )?.title ?? W.thatPart,
                  )}
                </span>
              )}
              {rel.origin.kind === 'card' && depth === 0 && (
                <span className="text-muted-foreground text-xs">{W.originCard}</span>
              )}
              <button
                type="button"
                title={W.loopBasis}
                aria-label={`${rel.title}：${W.loopBasis}`}
                className="text-muted-foreground hover:text-foreground ms-auto"
                onClick={() => panel.show({ kind: 'loop', loopId: rel.loopSessionId })}
              >
                <InfoIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
