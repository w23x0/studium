import { useCallback, useState } from 'react';
import { ChevronDownIcon, PencilIcon, RotateCcwIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { Modal } from '@/components/input/modal';
import { api } from '../../api.ts';
import type { ConversationModelSettings, ModelSelection } from '../../../shared/model-settings.ts';
import { useModelSettings } from './use-model-settings.ts';

const EFFORT: Record<string, string> = {
  default: '自动',
  none: '不思考',
  off: '不思考',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};
const ENGINE_LABEL = { claude: 'Claude', codex: 'Codex', pi: 'pi' } as const;

export function ConversationControls({ sessionId }: { sessionId: string }) {
  const read = useCallback(() => api.conversationModel(sessionId), [sessionId]);
  const { data, error, reload } = useModelSettings<ConversationModelSettings>(read, sessionId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [editingModel, setEditingModel] = useState(false);
  const save = async (selection: ModelSelection) => {
    if (data === undefined) return;
    setSaving(true);
    setSaveError('');
    try {
      await api.setConversationModel(sessionId, data.engine, selection, data.connection.revision);
      setEditingModel(false);
      await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  if (data === undefined)
    return (
      <div className="text-muted-foreground flex h-7 items-center px-1 text-xs">
        {error || '正在读取模型…'}
        {error && (
          <button className="ms-2 underline" onClick={() => void reload()}>
            重试
          </button>
        )}
      </div>
    );
  const selected =
    data.selection.model === undefined
      ? data.models.find((m) => m.isDefault === true)
      : data.models.find(
          (m) => m.id === data.selection.model || m.resolvedModel === data.selection.model,
        );
  const model = selected?.id ?? data.selection.model ?? '';
  const effort = data.selection.effort ?? 'default';
  const apiMode = data.connection.mode === 'api';
  const efforts = apiMode ? data.efforts : (selected?.efforts ?? []);
  const label = selected?.label ?? data.current?.model ?? (model || ENGINE_LABEL[data.engine]);
  const problem = saveError || error || data.error;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 text-xs"
      data-testid="conversation-model-controls"
    >
      <Menu>
        <MenuTrigger
          disabled={saving}
          aria-label="模型与思考强度"
          className="text-muted-foreground hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium disabled:opacity-60"
        >
          <SparklesIcon className="size-3.5 shrink-0" />
          {/* 手机单行输入框里只留图标（data-model-label 的两段藏起来） */}
          <span data-model-label className="truncate">
            {label}
          </span>
          <span data-model-label className="text-muted-foreground/70 shrink-0 font-normal">
            {EFFORT[effort] ?? effort}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
        </MenuTrigger>
        <MenuContent side="top" align="start" className="min-w-60">
          <MenuLabel>
            {ENGINE_LABEL[data.engine]} · 当前实际：{data.current?.model ?? '尚未运行'}
          </MenuLabel>
          {data.models.length > 0 && (
            <MenuRadioGroup
              value={model}
              onValueChange={(v) => {
                const next = data.models.find((m) => m.id === v);
                if (next !== undefined)
                  void save({
                    model: next.id,
                    effort: next.efforts.includes(effort) ? effort : 'default',
                  });
              }}
            >
              {data.models.map((m) => (
                <MenuRadioItem key={m.id} value={m.id}>
                  {m.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          )}
          {apiMode && (
            <MenuItem
              onClick={() => {
                setCustomModel(model);
                setEditingModel(true);
              }}
            >
              <PencilIcon />
              手填模型 ID…
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuLabel>思考强度</MenuLabel>
          <MenuRadioGroup
            value={effort}
            onValueChange={(v) => {
              if (model) void save({ model, effort: v as string });
            }}
          >
            <MenuRadioItem value="default" disabled={!model}>
              自动
            </MenuRadioItem>
            {effort !== 'default' && !efforts.includes(effort) && (
              <MenuRadioItem value={effort}>{EFFORT[effort] ?? effort}</MenuRadioItem>
            )}
            {efforts.map((e) => (
              <MenuRadioItem key={e} value={e} disabled={!model}>
                {EFFORT[e] ?? e}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem onClick={() => void save({})}>
            <RotateCcwIcon />
            恢复默认
          </MenuItem>
          {apiMode && (
            <p className="text-muted-foreground max-w-60 px-2 py-1 text-xs">
              {model
                ? '可用的思考强度由 API 服务决定。'
                : '请先选择模型；第一次选的也作为此 API 下新对话的默认模型。'}
            </p>
          )}
        </MenuContent>
      </Menu>
      {data.pending && (
        <span className="text-muted-foreground truncate">
          已换成 {ENGINE_LABEL[data.engine]}，下一轮生效
        </span>
      )}
      {problem && (
        <span
          role="alert"
          className="text-destructive-foreground flex min-w-0 items-center gap-1.5"
        >
          <span className="truncate" title={problem}>
            {problem}
          </span>
          <button className="shrink-0 underline" onClick={() => void reload()}>
            重试
          </button>
        </span>
      )}
      {editingModel && (
        <Modal
          label="手填模型 ID"
          onClose={() => setEditingModel(false)}
          className="w-[26rem] max-w-full p-5"
        >
          <form
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (customModel.trim()) void save({ model: customModel.trim(), effort: 'default' });
            }}
          >
            <h2 className="text-base font-semibold">手填模型 ID</h2>
            <input
              autoFocus
              className="bg-background border-input focus:border-ring h-9 rounded-lg border px-3 outline-none"
              aria-label="API 模型 ID"
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="服务商提供的准确模型 ID"
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditingModel(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saving || !customModel.trim()}>
                应用
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
