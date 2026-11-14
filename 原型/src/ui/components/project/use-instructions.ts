import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectInstructionsResponse } from '../../../shared/protocol.ts';
import { api, subscribeResync } from '../../api.ts';
import { projectApi } from '../../api-project.ts';

interface Draft {
  text: string;
  baseText: string;
  baseLine: number;
}
interface Editor extends Draft {
  current?: ProjectInstructionsResponse;
  restored: boolean;
}
const drafts = new Map<string, Draft>();
const storageKey = (project: string) => `studium-instructions-draft:${project}`;
const revision = (current: ProjectInstructionsResponse) => current.history.at(-1)?.line ?? 0;

function readDraft(project: string): Draft | undefined {
  try {
    const stored = sessionStorage.getItem(storageKey(project));
    if (stored !== null) {
      const value: unknown = JSON.parse(stored);
      if (
        typeof value === 'object' &&
        value !== null &&
        'text' in value &&
        typeof value.text === 'string' &&
        'baseText' in value &&
        typeof value.baseText === 'string' &&
        'baseLine' in value &&
        typeof value.baseLine === 'number' &&
        Number.isInteger(value.baseLine)
      ) {
        return { text: value.text, baseText: value.baseText, baseLine: value.baseLine };
      }
    }
  } catch {
    // 隐私模式或旧的损坏草稿：仍可用当前标签页内存里的草稿，不影响编辑。
  }
  return drafts.get(project);
}

function keepDraft(project: string, draft: Draft | undefined): void {
  if (draft === undefined) drafts.delete(project);
  else drafts.set(project, draft);
  try {
    if (draft === undefined) sessionStorage.removeItem(storageKey(project));
    else sessionStorage.setItem(storageKey(project), JSON.stringify(draft));
  } catch {
    // 浏览器禁用了存储时，页面切换仍由上面的内存副本保留；不能保证关闭标签后恢复。
  }
}

export function useInstructions(projectId: string) {
  const [editor, setEditor] = useState<Editor>(() => {
    const saved = readDraft(projectId);
    return saved === undefined
      ? { text: '', baseText: '', baseLine: 0, restored: false }
      : { ...saved, restored: true };
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true);
    try {
      const current = await projectApi.instructions(projectId);
      if (request !== sequence.current) return;
      setEditor((previous) => {
        const untouched = previous.text.trim() === previous.baseText;
        const same = previous.text.trim() === current.text;
        if (untouched || same)
          return {
            current,
            text: current.text,
            baseText: current.text,
            baseLine: revision(current),
            restored: false,
          };
        return { ...previous, current };
      });
      setError('');
    } catch (e) {
      if (request === sequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [projectId]);
  useEffect(() => {
    void reload();
    const resync = subscribeResync(() => {
      void reload();
    });
    const stop = api.events((event) => {
      if (
        event.type === 'record' &&
        event.sessionId === projectId &&
        event.record.type === 'project_instructions'
      )
        void reload();
    });
    const visible = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, 20000);
    return () => {
      sequence.current++;
      stop();
      resync();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [projectId, reload]);
  const dirty = editor.text.trim() !== editor.baseText;
  const conflict =
    editor.current !== undefined &&
    revision(editor.current) !== editor.baseLine &&
    editor.text.trim() !== editor.current.text;
  useEffect(() => {
    if (editor.current === undefined) return;
    keepDraft(
      projectId,
      dirty || conflict
        ? { text: editor.text, baseText: editor.baseText, baseLine: editor.baseLine }
        : undefined,
    );
  }, [projectId, editor, dirty, conflict]);
  const edit = (text: string) => {
    setSaved(false);
    setEditor((previous) => ({ ...previous, text }));
  };
  /** 只换编辑器内容，不写到服务器；历史版本也从当前版本继续产生新的一版。 */
  const useText = (text: string) => {
    setSaved(false);
    setEditor((previous) =>
      previous.current === undefined
        ? previous
        : {
            ...previous,
            text,
            baseText: previous.current.text,
            baseLine: revision(previous.current),
            restored: false,
          },
    );
  };
  const rebase = () => useText(editor.text);
  const save = async () => {
    if (editor.current === undefined || saving || conflict || !dirty) return;
    const submitted = editor.text.trim();
    setSaving(true);
    setError('');
    try {
      const current = await projectApi.saveInstructions(projectId, submitted, editor.baseLine);
      sequence.current++;
      setLoading(false);
      setEditor((previous) => ({
        ...previous,
        current,
        text: previous.text.trim() === submitted ? current.text : previous.text,
        baseText: current.text,
        baseLine: revision(current),
        restored: false,
      }));
      setSaved(true);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await reload();
      setError(message);
    } finally {
      setSaving(false);
    }
  };
  return {
    ...editor,
    dirty,
    conflict,
    error,
    loading,
    saving,
    saved,
    edit,
    useText,
    rebase,
    reload,
    save,
  };
}
