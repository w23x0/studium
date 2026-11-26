import { useState } from 'react';
import type {
  MaterialOwner,
  ProjectMaterialView,
  ProjectSummary,
} from '../../../shared/protocol.ts';
import { Modal } from '../input/modal.tsx';
import { Button } from '../ui/button.tsx';
import type { MaterialAction } from './material-row.tsx';

export type MaterialChange =
  | { kind: 'delete' }
  | { kind: 'classify'; to: '资料' | '学过的' }
  | { kind: 'owner'; owner: MaterialOwner };

export function MaterialDialog(props: {
  action: MaterialAction;
  material: ProjectMaterialView;
  projectId: string;
  projects: ProjectSummary[];
  onClose: () => void;
  onApply: (change: MaterialChange) => Promise<void>;
}) {
  const { action, material } = props;
  const [owner, setOwner] = useState<'learner' | 'project'>(material.owner?.kind ?? 'project');
  const [selected, setSelected] = useState<string[]>(
    material.owner?.kind === 'project' ? material.owner.projects : [props.projectId],
  );
  const [category, setCategory] = useState<'资料' | '学过的'>(material.learned ? '学过的' : '资料');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title =
    action === 'delete' ? '删除这份资料' : action === 'owner' ? '谁能使用这份资料' : '修改资料分类';
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await props.onApply(
        action === 'owner'
          ? {
              kind: 'owner',
              owner:
                owner === 'learner' ? { kind: 'learner' } : { kind: 'project', projects: selected },
            }
          : action === 'classify'
            ? { kind: 'classify', to: category }
            : { kind: 'delete' },
      );
      props.onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      label={title}
      onClose={() => {
        if (!busy) props.onClose();
      }}
      className="w-full max-w-lg p-5 sm:p-6"
    >
      <h2 className="pr-6 text-lg font-medium">{title}</h2>
      <p className="text-muted-foreground mt-2 text-sm break-words">
        {material.title || '未命名资料'}
      </p>
      <form
        className="mt-5 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {action === 'delete' && (
          <p className="text-sm leading-relaxed">
            这份资料会从所有项目中移除，以后学习时不再读取。已有引用仍能查到保留的内容。
          </p>
        )}
        {action === 'classify' && (
          <fieldset disabled={busy} className="flex flex-col gap-3 text-sm">
            <legend className="sr-only">资料分类</legend>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
              <input
                className="mt-1 accent-primary"
                type="radio"
                name="material-category"
                checked={category === '资料'}
                onChange={() => setCategory('资料')}
              />
              <span>
                <span className="block font-medium">参考资料</span>
                <span className="text-muted-foreground mt-1 block text-xs leading-relaxed">
                  教材、课程材料，以及需要配着学的内容。
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
              <input
                className="mt-1 accent-primary"
                type="radio"
                name="material-category"
                checked={category === '学过的'}
                onChange={() => setCategory('学过的')}
              />
              <span>
                <span className="block font-medium">学过的材料</span>
                <span className="text-muted-foreground mt-1 block text-xs leading-relaxed">
                  自己的笔记、在别处学习的对话。用于了解经历，不等于已经掌握。
                </span>
              </span>
            </label>
            <p className="text-muted-foreground text-xs leading-relaxed">
              原件、可读内容和使用范围都会保留。
            </p>
          </fieldset>
        )}
        {action === 'owner' && (
          <fieldset disabled={busy} className="flex flex-col gap-3 text-sm">
            <legend className="sr-only">使用范围</legend>
            <label className="flex pointer-coarse:min-h-10 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="material-owner"
                checked={owner === 'learner'}
                onChange={() => setOwner('learner')}
                className="accent-primary"
              />
              所有项目都能使用
            </label>
            <label className="flex pointer-coarse:min-h-10 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="material-owner"
                checked={owner === 'project'}
                onChange={() => setOwner('project')}
                className="accent-primary"
              />
              只给指定项目使用
            </label>
            {owner === 'project' && (
              <div className="max-h-56 overflow-y-auto rounded-lg border px-3 py-1">
                {props.projects.map((project) => (
                  <label
                    key={project.mainSessionId}
                    className="flex min-h-11 cursor-pointer items-center gap-3 py-2"
                  >
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={selected.includes(project.mainSessionId)}
                      onChange={(e) =>
                        setSelected((ids) =>
                          e.target.checked
                            ? [...ids, project.mainSessionId]
                            : ids.filter((id) => id !== project.mainSessionId),
                        )
                      }
                    />
                    <span className="min-w-0 break-words">
                      {project.title || '未命名项目'}
                      {project.mainSessionId === props.projectId && (
                        <span className="text-muted-foreground ml-2 text-xs">当前项目</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}
            {owner === 'project' && selected.length === 0 && (
              <p className="text-destructive-foreground text-xs">至少选择一个项目。</p>
            )}
            {owner === 'project' && selected.length > 0 && !selected.includes(props.projectId) && (
              <p className="text-muted-foreground text-xs">
                保存后，这份资料会从当前项目的列表中移出。
              </p>
            )}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-destructive-foreground text-sm break-words">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            className="px-4"
            disabled={busy}
            onClick={props.onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            variant={action === 'delete' ? 'destructive' : 'default'}
            className="px-4"
            disabled={
              busy ||
              (action === 'owner' && owner === 'project' && selected.length === 0) ||
              (action === 'classify' && category === (material.learned ? '学过的' : '资料'))
            }
          >
            {busy ? '正在保存…' : action === 'delete' ? '删除资料' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
