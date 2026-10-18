// 项目页（照 Claude 项目页的布局）：左边是项目名、想学的方向与期限、进度一行；一个输入框（说的话进项目对话，
// 发完跳过去）和“下一步学什么”；有等你选的选项、今天该做的就放在输入框下面；再下面是项目里的对话（按学习状态分组，
// 只列一遍）。右边一栏是项目资料、提醒、阶段复盘、我的产出；窄时排到下面。
// 学习之间的来龙去脉、练习里看到的、资料 / 知识点 / 记录 / 教法这些入口在开发者面板里（面板首页）。
import { useState, type ReactNode } from 'react';
import type { ProjectOverview, SessionSummary } from '../../shared/protocol.ts';
import { Button } from '@/components/ui/button';
import { InputComposer } from '@/components/input/composer';
import { api } from '../api.ts';
import { useLoad } from '../hooks/use-load.ts';
import { progressOf } from '../project-page-model.ts';
import { W } from '../wording.ts';
import { crossOf } from '../cross-model.ts';
import { ChoiceCardBox, revisitOf } from './choice-card.tsx';
import { DeadlineLine, ProjectMaterials } from './project-materials.tsx';
import { OutputsSection } from './outputs/outputs-section.tsx';
import { Loading } from './evidence/parts.tsx';
import { RemindersSection } from './longterm/reminders.tsx';
import { ReviewsSection } from './longterm/reviews.tsx';
import { TodaySection } from './longterm/today.tsx';
import { ProjectChats } from './project-chats.tsx';

export function ProjectHome(props: {
  projectId: string;
  /** 这个项目里的学习、谈话、复盘、写产出对话（主对话不在里面）。 */
  tasks: SessionSummary[];
  header: ReactNode;
  /** 打开项目对话（主对话）。 */
  onOpenChat: () => void;
  onError: (e: unknown) => void;
}) {
  const r = useLoad(`overview:${props.projectId}`, () => api.overview(props.projectId));
  const o = r.data?.overview;
  return (
    <div data-testid="project-home" className="@container flex h-full flex-col">
      {props.header}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-6 pt-4 pb-16">
          {!o ? (
            <Loading error={r.error} />
          ) : (
            // 宽时两栏：左边项目与对话，右边资料等；窄时右栏排在下面
            <div className="grid grid-cols-1 gap-8 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="flex min-w-0 flex-col gap-6">
                <Head overview={o} projectId={props.projectId} onError={props.onError} />
                <Ask
                  overview={o}
                  projectId={props.projectId}
                  onSent={props.onOpenChat}
                  onError={props.onError}
                />
                <TodaySection
                  key={o.today?.date ?? ''}
                  overview={o}
                  projectId={props.projectId}
                  onOpenChat={props.onOpenChat}
                  onError={props.onError}
                />
                <ProjectChats
                  projectId={props.projectId}
                  tasks={props.tasks}
                  overview={o}
                  onError={props.onError}
                />
              </div>
              {/* 右栏自成一个容器：里面各节按右栏的宽窄排版 */}
              <aside className="@container flex min-w-0 flex-col gap-6">
                <ProjectMaterials projectId={props.projectId} onError={props.onError} />
                <RemindersSection
                  projectId={props.projectId}
                  overview={o}
                  onError={props.onError}
                />
                <ReviewsSection projectId={props.projectId} onError={props.onError} />
                <OutputsSection projectId={props.projectId} />
              </aside>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 项目名、想学的方向、期限（可改）、进度一行。 */
function Head(props: {
  overview: ProjectOverview;
  projectId: string;
  onError: (e: unknown) => void;
}) {
  const o = props.overview;
  const progress = W.progress(progressOf(o.groups));
  return (
    <div className="flex flex-col gap-2">
      <h1 className="font-serif text-3xl tracking-tight">{o.title}</h1>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm">
        <div className="min-w-0 flex-1">
          <span className="text-muted-foreground">{W.goal}：</span>
          <span className={o.goal === undefined ? 'text-muted-foreground' : ''}>
            {o.goal ?? W.goalMissing}
          </span>
        </div>
        <DeadlineLine projectId={props.projectId} onError={props.onError} />
      </div>
      {progress !== '' && (
        <div data-testid="project-progress" className="text-muted-foreground text-sm">
          {progress}
        </div>
      )}
    </div>
  );
}

/**
 * 输入框：说的话发进项目对话，发完跳过去。旁边“下一步学什么”（有还没选的选项时不显示），
 * 等你选的选项放在下面。
 */
function Ask(props: {
  overview: ProjectOverview;
  projectId: string;
  onSent: () => void;
  onError: (e: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const cards = props.overview.groups.awaitingChoice;
  return (
    <div className="flex flex-col gap-3">
      <InputComposer
        placeholder={W.projectInput}
        onSend={async (text, images) => {
          await api.send(props.projectId, text, images);
          props.onSent();
        }}
      />
      {cards.length === 0 && (
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            data-testid="project-next-step"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              api
                .requestCard(props.projectId)
                .catch(props.onError)
                .finally(() => setBusy(false));
            }}
          >
            {busy ? '正在想下一步…' : W.nextStep}
          </Button>
        </div>
      )}
      {cards.length > 0 && (
        <div data-testid="group-awaiting" className="flex flex-col gap-2">
          {cards.map((c) => (
            <ChoiceCardBox
              key={c.cardId}
              cardId={c.cardId}
              recommended={c.recommended}
              options={c.options.map((x) => ({
                title: x.title,
                reason: x.reason,
                revisit: revisitOf(x),
                cross: crossOf(x),
                stageCheck: x.ticket.stageCheck === true,
              }))}
              onError={props.onError}
            />
          ))}
        </div>
      )}
    </div>
  );
}
