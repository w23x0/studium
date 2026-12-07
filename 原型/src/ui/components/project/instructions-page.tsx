import { useRef, useState, type ReactNode } from 'react';
import { CheckIcon, GlobeIcon, HistoryIcon, RefreshCwIcon, SaveIcon } from 'lucide-react';
import { Button } from '../ui/button.tsx';
import { Modal } from '../input/modal.tsx';
import { cn } from '../../lib/utils.ts';
import { projectTime } from './project-format.ts';
import { GLOBAL_SCOPE_KEY, useInstructions } from './use-instructions.ts';

interface InstructionsPageProps {
  projectId: string;
  header: ReactNode;
}

export function ProjectInstructionsPage(props: InstructionsPageProps) {
  const [tab, setTab] = useState<'project' | 'global'>('project');
  const scopeKey = tab === 'global' ? GLOBAL_SCOPE_KEY : props.projectId;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="project-instructions-page">
      {props.header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-(--gutter) pt-4 pb-16 sm:pt-8">
          <div className="mb-5 flex gap-1.5 border-b pb-3" role="tablist" aria-label="说明适用范围">
            <Button
              size="sm"
              variant={tab === 'project' ? 'secondary' : 'ghost'}
              role="tab"
              aria-selected={tab === 'project'}
              onClick={() => setTab('project')}
            >
              本项目长期说明
            </Button>
            <Button
              size="sm"
              variant={tab === 'global' ? 'secondary' : 'ghost'}
              role="tab"
              aria-selected={tab === 'global'}
              onClick={() => setTab('global')}
            >
              <GlobeIcon className="size-3.5" />
              全局个人说明（跨项目通用）
            </Button>
          </div>
          <InstructionsEditorBody key={scopeKey} scopeKey={scopeKey} isGlobal={tab === 'global'} />
        </div>
      </div>
    </div>
  );
}

function InstructionsEditorBody(props: { scopeKey: string; isGlobal: boolean }) {
  const editor = useInstructions(props.scopeKey);
  const input = useRef<HTMLTextAreaElement>(null);
  const [replaceWith, setReplaceWith] = useState<string>();
  const current = editor.current;
  const tooLong = current !== undefined && editor.text.trim().length > current.limit;
  const useText = (text: string) => {
    editor.useText(text);
    setReplaceWith(undefined);
    input.current?.focus();
    input.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const requestText = (text: string) => {
    if (editor.dirty && text !== editor.text) setReplaceWith(text);
    else useText(text);
  };
  return (
    <>
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {props.isGlobal ? '全局个人说明' : '本项目长期说明'}
          </h1>
          <p className="text-muted-foreground mt-1.5 max-w-xl text-sm leading-relaxed">
            {props.isGlobal
              ? '跨所有项目与随手快问长期生效的个人习惯、设备环境或沟通要求。也可在任意讨论串里直接口头交代，由模型更新并支持一键撤销。'
              : '仅对当前项目生效的边界条件、规格目标或资料约定。新讨论串开场自动带上，已有讨论串在下次发话时从尾部增量同步。'}
          </p>
        </div>
        <Button
          variant="ghost"
          className="shrink-0"
          disabled={editor.loading || editor.saving}
          onClick={() => void editor.reload()}
          aria-label="刷新说明"
        >
          <RefreshCwIcon className={cn(editor.loading && 'animate-spin')} />
          <span className="hidden sm:inline">刷新</span>
        </Button>
      </div>
      {editor.restored && (
        <p className="text-muted-foreground mb-4 text-sm" role="status">
          已恢复你尚未保存的草稿。
        </p>
      )}
      {editor.conflict && current !== undefined && (
        <section
          className="border-primary/30 bg-primary/5 mb-5 rounded-xl border p-4"
          aria-label="说明有新版本"
        >
          <h2 className="text-sm font-medium">说明已在别处更新，你的草稿还在</h2>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
            先核对现在生效的内容，再决定从哪一份继续编辑。
          </p>
          <div className="bg-background mt-3 max-h-48 overflow-y-auto rounded-lg border px-3 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words">
            {current.text || '（当前说明为空）'}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={editor.saving}
              onClick={() => requestText(current.text)}
            >
              从当前版本重新编辑
            </Button>
            <Button variant="ghost" disabled={editor.saving} onClick={editor.rebase}>
              保留草稿继续编辑
            </Button>
          </div>
        </section>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void editor.save();
        }}
      >
        <div className="mb-2 flex items-center justify-between gap-3">
          <label htmlFor="instructions-textarea" className="text-sm font-medium">
            {props.isGlobal ? '全局说明正文' : '项目说明正文'}
          </label>
          <span className="text-muted-foreground text-xs" aria-live="polite">
            {editor.saving
              ? '正在保存…'
              : editor.dirty
                ? '未保存的改动'
                : editor.saved
                  ? '已保存'
                  : current
                    ? `当前版本 v${String(current.rev)}`
                    : '正在读取…'}
          </span>
        </div>
        <textarea
          ref={input}
          id="instructions-textarea"
          value={editor.text}
          disabled={current === undefined}
          onChange={(e) => editor.edit(e.target.value)}
          placeholder={
            props.isGlobal
              ? '例如：我习惯用 Python + NumPy 验算；默认不要在结尾加客套反问…'
              : '例如：本项目电源输入 24VDC，目标输出 800VDC，优先参考已导入的 TI 应用笔记…'
          }
          className="bg-card focus:border-primary/50 focus:ring-primary/15 min-h-64 w-full resize-y rounded-xl border p-4 text-base leading-7 outline-none focus:ring-2 disabled:opacity-60 sm:min-h-72"
        />
        <div className="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 text-xs">
          <p className="text-muted-foreground max-w-lg leading-relaxed">
            与讨论串里当场说的话冲突时，始终以当场说的为准。
          </p>
          {current !== undefined && (
            <span
              className={cn(
                'shrink-0 tabular-nums',
                tooLong ? 'text-destructive-foreground' : 'text-muted-foreground',
              )}
            >
              {editor.text.trim().length.toLocaleString()} / {current.limit.toLocaleString()} 字
            </span>
          )}
        </div>
        {tooLong && (
          <p className="text-destructive-foreground mt-2 text-sm">内容超过上限，请精简后再保存。</p>
        )}
        {editor.error && (
          <p
            role="alert"
            className="text-destructive-foreground mt-3 text-sm leading-relaxed break-words"
          >
            {editor.error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            className="px-5"
            disabled={
              current === undefined || !editor.dirty || editor.conflict || editor.saving || tooLong
            }
          >
            {editor.saved && !editor.dirty ? <CheckIcon /> : <SaveIcon />}
            {editor.saving ? '正在保存…' : '保存说明'}
          </Button>
          {editor.dirty && current !== undefined && (
            <Button
              type="button"
              variant="ghost"
              disabled={editor.saving}
              onClick={() => requestText(current.text)}
            >
              放弃草稿
            </Button>
          )}
        </div>
      </form>
      <section className="mt-10 border-t pt-6" aria-label="说明修改记录">
        <h2 className="flex items-center gap-2 text-base font-medium">
          <HistoryIcon className="text-muted-foreground size-4" />
          修改记录
        </h2>
        {current !== undefined && current.history.length === 0 && (
          <p className="text-muted-foreground py-6 text-sm">还没有保存过说明。</p>
        )}
        <div className="mt-3 divide-y">
          {current !== undefined &&
            [...current.history].reverse().map((version, index) => (
              <details key={version.line} className="py-4">
                <summary className="cursor-pointer text-sm">
                  <span className="ml-1 inline-flex flex-wrap items-center gap-x-3 gap-y-1.5 align-middle">
                    <span>{projectTime(version.at)}</span>
                    <span className="text-muted-foreground text-xs">
                      {version.by === 'learner' ? '你保存的' : '讨论串代写'}
                    </span>
                    {index === 0 && (
                      <span className="text-primary bg-primary/8 rounded px-2 py-0.5 text-xs">
                        当前生效
                      </span>
                    )}
                  </span>
                </summary>
                <div className="bg-card/50 mt-3 rounded-lg border p-3 sm:p-4">
                  <p className="max-h-80 overflow-y-auto text-sm leading-7 whitespace-pre-wrap break-words">
                    {version.text || '（说明为空）'}
                  </p>
                  <Button
                    variant="outline"
                    className="mt-4 h-9"
                    disabled={editor.saving}
                    onClick={() => requestText(version.text)}
                  >
                    带回编辑
                  </Button>
                </div>
              </details>
            ))}
        </div>
      </section>
      {replaceWith !== undefined && (
        <Modal
          label="替换当前草稿"
          onClose={() => setReplaceWith(undefined)}
          className="w-full max-w-sm p-5"
        >
          <h2 className="pr-6 text-lg font-medium">替换当前草稿</h2>
          <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
            当前有尚未保存的修改。继续会把选中的版本放进编辑框，替换这份草稿；不会直接保存。
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setReplaceWith(undefined)}>
              取消
            </Button>
            <Button onClick={() => useText(replaceWith)}>替换草稿</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
