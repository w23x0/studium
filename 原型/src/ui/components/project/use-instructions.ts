import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectInstructionsResponse } from '../../../shared/protocol.ts';
import { api, subscribeResync } from '../../api.ts';
import { projectApi } from '../../api-project.ts';

export const GLOBAL_SCOPE_KEY = '__global__';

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
const storageKey = (scope: string) => `studium-instructions-draft:${scope}`;
const revision = (current: ProjectInstructionsResponse) => current.rev;

function readDraft(scope: string): Draft | undefined {
  try {
    const stored = sessionStorage.getItem(storageKey(scope));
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
    // 忽略损坏草稿
  }
  return drafts.get(scope);
}

function keepDraft(scope: string, draft: Draft | undefined): void {
  if (draft === undefined) drafts.delete(scope);
  else drafts.set(scope, draft);
  try {
    if (draft === undefined) sessionStorage.removeItem(storageKey(scope));
    else sessionStorage.setItem(storageKey(scope), JSON.stringify(draft));
  } catch {
    // 隐私模式凭内存保留
  }
}

export function useInstructions(scopeKey: string) {
  const isGlobal = scopeKey === GLOBAL_SCOPE_KEY;
  const [editor, setEditor] = useState<Editor>(() => {
    const saved = readDraft(scopeKey);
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
      const current = isGlobal
        ? await api.globalInstructions()
        : await projectApi.instructions(scopeKey);
      if (request !== sequence.current) return;
      setEditor((previous) => {
        const untouched = previous.text.trim() === previous.baseText;
        const same = previous.text.trim() === current.text;
        if (untouched || same) {
          return {
            current,
            text: current.text,
            baseText: current.text,
            baseLine: revision(current),
            restored: false,
          };
        }
        return { ...previous, current };
      });
      setError('');
    } catch (e) {
      if (request === sequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [scopeKey, isGlobal]);

  useEffect(() => {
    void reload();
    const resync = subscribeResync(() => {
      void reload();
    });
    const stop = api.events((event) => {
      if (isGlobal && event.type === 'global_instructions') void reload();
      if (
        !isGlobal &&
        event.type === 'record' &&
        event.sessionId === scopeKey &&
        event.record.type === 'project_instructions'
      ) {
        void reload();
      }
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
  }, [scopeKey, isGlobal, reload]);

  const dirty = editor.text.trim() !== editor.baseText;
  const conflict =
    editor.current !== undefined &&
    revision(editor.current) !== editor.baseLine &&
    editor.text.trim() !== editor.current.text;
  useEffect(() => {
    if (editor.current === undefined) return;
    keepDraft(
      scopeKey,
      dirty || conflict
        ? { text: editor.text, baseText: editor.baseText, baseLine: editor.baseLine }
        : undefined,
    );
  }, [scopeKey, editor, dirty, conflict]);

  const edit = (text: string) => {
    setSaved(false);
    setEditor((previous) => ({ ...previous, text }));
  };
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
      const current = isGlobal
        ? await api.saveGlobalInstructions(submitted, editor.baseLine)
        : await projectApi.saveInstructions(scopeKey, submitted, editor.baseLine);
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
