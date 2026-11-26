import { useRef, useState, type ReactNode } from 'react';
import { CheckIcon, HistoryIcon, RefreshCwIcon, SaveIcon } from 'lucide-react';
import { Button } from '../ui/button.tsx';
import { Modal } from '../input/modal.tsx';
import { cn } from '../../lib/utils.ts';
import { projectTime } from './project-format.ts';
import { useInstructions } from './use-instructions.ts';

interface InstructionsPageProps {
  projectId: string;
  header: ReactNode;
}

export function ProjectInstructionsPage(props: InstructionsPageProps) {
  return <InstructionsContent key={props.projectId} {...props} />;
}

function InstructionsContent(props: InstructionsPageProps) {
  const editor = useInstructions(props.projectId);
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
    <div className="flex h-full min-h-0 flex-col" data-testid="project-instructions-page">
      {props.header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-(--gutter) pt-2 pb-16 sm:pt-10 md:pt-6">
          <div className="mb-6 flex items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight max-md:sr-only">长期说明</h1>
              <p className="text-muted-foreground mt-2 max-w-xl text-sm leading-relaxed max-md:mt-0">
                写下这个项目需要一直记住的要求与条件。也可以在项目对话里说“记住…”，由它代写。
              </p>
            </div>
            <Button
              variant="ghost"
              className="shrink-0"
              disabled={editor.loading || editor.saving}
              onClick={() => void editor.reload()}
              aria-label="刷新长期说明"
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
              className="mb-5 rounded-xl border border-primary/30 bg-primary/5 p-4"
              aria-label="说明有新版本"
            >
              <h2 className="text-sm font-medium">说明已在别处更新，你的草稿还在</h2>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                先核对现在生效的内容，再决定从哪一份继续编辑。这里的选择不会直接保存。
              </p>
              <div className="bg-background mt-3 max-h-48 overflow-y-auto rounded-lg border px-3 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words">
                {current.text || '（当前说明为空）'}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="h-auto min-h-8 whitespace-normal"
                  disabled={editor.saving}
                  onClick={() => requestText(current.text)}
                >
                  从当前版本重新编辑
                </Button>
                <Button
                  variant="ghost"
                  className="h-auto min-h-8 whitespace-normal"
                  disabled={editor.saving}
                  onClick={editor.rebase}
                >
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
              <label htmlFor="project-instructions" className="text-sm font-medium">
                项目长期说明
              </label>
              <span className="text-muted-foreground text-xs" aria-live="polite">
                {editor.saving
                  ? '正在保存…'
                  : editor.dirty
                    ? '未保存的改动'
                    : editor.saved
                      ? '已保存'
                      : current
                        ? '当前版本'
                        : '正在读取…'}
              </span>
            </div>
            <textarea
              ref={input}
              id="project-instructions"
              value={editor.text}
              disabled={current === undefined}
              onChange={(e) => editor.edit(e.target.value)}
              placeholder="例如学习范围、使用的设备、希望怎样讨论。只写需要长期保留的内容。"
              className="bg-card focus:border-primary/50 focus:ring-primary/15 min-h-72 w-full resize-y rounded-xl border p-4 text-base leading-7 outline-none focus:ring-2 disabled:opacity-60 sm:min-h-80"
              aria-describedby="instructions-hint"
            />
            <div className="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 text-xs">
              <p id="instructions-hint" className="text-muted-foreground max-w-lg leading-relaxed">
                草稿会保留，保存后才生效。新的学习会带上新版说明；已有对话也会收到相关改动。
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
              <p className="text-destructive-foreground mt-2 text-sm">
                内容超过上限，请精简后再保存。
              </p>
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
                  current === undefined ||
                  !editor.dirty ||
                  editor.conflict ||
                  editor.saving ||
                  tooLong
                }
              >
                {editor.saved && !editor.dirty ? <CheckIcon /> : <SaveIcon />}
                {editor.saving ? '正在保存…' : '保存说明'}
              </Button>
              {editor.dirty && current !== undefined && (
                <Button
                  type="button"
                  variant="ghost"
                  className=""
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
            <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
              每次保存都留一版。把旧内容带回编辑后，仍需点击保存才会生效。
            </p>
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
                          {version.by === 'learner' ? '你修改的' : '项目对话代写'}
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
                        className="mt-4 h-10"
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
        </div>
      </div>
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
            <Button variant="ghost" className="" onClick={() => setReplaceWith(undefined)}>
              取消
            </Button>
            <Button className="" onClick={() => useText(replaceWith)}>
              替换草稿
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
