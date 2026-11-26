// 左栏（与全部项目页）一行的“⋯”菜单：前面可以放这一行自己的几项（项目：资料、项目说明；讨论串：结束），
// 后面是共用的重命名、置顶 / 取消置顶、删除。删除有两种：项目只从列表藏起来；讨论串真删（删前确认，不能撤销）。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EllipsisIcon, PencilIcon, PinIcon, PinOffIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { Modal } from '@/components/input/modal';
import { cn } from '@/lib/utils';
import type { SidebarAction } from '../../../shared/sidebar.ts';
import { W } from '../../wording.ts';

const S = W.sidebar;

export interface RowActions {
  pinned: boolean;
  /** 改名框里先填的名字。 */
  currentTitle: string;
  /** 删除前的确认里说清删掉意味着什么。 */
  removeHint: string;
  onAct: (action: SidebarAction, title?: string) => void;
  /** 给了就用它来删（讨论串：真删），不给就只从列表藏起来。 */
  remove?: { title: string; hint: string; go: string; run: () => Promise<void> };
}

/**
 * 行的“⋯”菜单与它弹出的改名框、删除确认。children 是行本身：拿到打开菜单的函数（好接右键）、
 * 菜单开着没有、和“⋯”按钮（放进行里）。
 */
export function RowMenu(props: {
  actions: RowActions;
  label: string;
  /** 放在共用几项前面的、这一行自己的菜单项。 */
  items?: ReactNode;
  children: (row: { openMenu: () => void; menuOpen: boolean; trigger: ReactNode }) => ReactNode;
  triggerClassName?: string;
}) {
  const { actions } = props;
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'remove' | undefined>();
  const trigger = (
    <MenuTrigger
      aria-label={`${props.label}：${S.more}`}
      data-testid="row-menu"
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'text-muted-foreground hover:text-foreground hover:bg-sidebar-row-hover flex size-6 shrink-0 items-center justify-center rounded-md',
        open
          ? 'opacity-100'
          : 'pointer-coarse:opacity-100 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100',
        props.triggerClassName,
      )}
    >
      <EllipsisIcon className="size-4" />
    </MenuTrigger>
  );
  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        {props.children({ openMenu: () => setOpen(true), menuOpen: open, trigger })}
        <MenuContent align="start" side="bottom">
          {props.items !== undefined && (
            <>
              {props.items}
              <MenuSeparator />
            </>
          )}
          <MenuItem onClick={() => setDialog('rename')}>
            <PencilIcon />
            {S.rename}
          </MenuItem>
          <MenuItem onClick={() => actions.onAct(actions.pinned ? 'unpin' : 'pin')}>
            {actions.pinned ? <PinOffIcon /> : <PinIcon />}
            {actions.pinned ? S.unpin : S.pin}
          </MenuItem>
          <MenuSeparator />
          <MenuItem destructive onClick={() => setDialog('remove')}>
            <Trash2Icon />
            {S.remove}
          </MenuItem>
        </MenuContent>
      </Menu>
      {dialog === 'rename' && (
        <RenameDialog
          initial={actions.currentTitle}
          onClose={() => setDialog(undefined)}
          onSave={(t) => {
            setDialog(undefined);
            actions.onAct('rename', t);
          }}
        />
      )}
      {dialog === 'remove' &&
        (actions.remove !== undefined ? (
          <ConfirmDialog
            title={actions.remove.title}
            hint={actions.remove.hint}
            go={actions.remove.go}
            onClose={() => setDialog(undefined)}
            onConfirm={actions.remove.run}
          />
        ) : (
          <ConfirmDialog
            title={S.removeTitle}
            hint={actions.removeHint}
            go={S.removeGo}
            onClose={() => setDialog(undefined)}
            onConfirm={() => {
              actions.onAct('hide');
              return Promise.resolve();
            }}
          />
        ))}
    </>
  );
}

/** 删之前问一句：标题、说明、取消 / 确定。确定在跑时按钮不能再点；出错留在框里。 */
export function ConfirmDialog(props: {
  title: string;
  hint: string;
  go: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return (
    <Modal label={props.title} onClose={props.onClose} className="w-[26rem] max-w-full p-5">
      <div className="flex flex-col gap-2 text-sm">
        <h2 className="text-base font-semibold">{props.title}</h2>
        <p className="text-muted-foreground">{props.hint}</p>
        {error !== undefined && <p className="text-destructive-foreground text-xs">{error}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {S.cancel}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            data-testid="confirm-remove"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(undefined);
              props
                .onConfirm()
                .then(props.onClose)
                .catch((e: unknown) => {
                  setError(e instanceof Error ? e.message : String(e));
                  setBusy(false);
                });
            }}
          >
            {props.go}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RenameDialog(props: {
  initial: string;
  onClose: () => void;
  onSave: (title: string) => void;
}) {
  const [text, setText] = useState(props.initial);
  const input = useRef<HTMLInputElement>(null);
  // 菜单关上时会把焦点还给“⋯”：稍等一下再把焦点放进输入框
  useEffect(() => {
    const t = setTimeout(() => input.current?.select(), 30);
    return () => clearTimeout(t);
  }, []);
  const ok = text.trim() !== '';
  return (
    <Modal label={S.renameTitle} onClose={props.onClose} className="w-[26rem] max-w-full p-5">
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) props.onSave(text.trim());
        }}
      >
        <h2 className="text-base font-semibold">{S.renameTitle}</h2>
        <input
          ref={input}
          aria-label={S.renameTitle}
          className="bg-background border-input focus:border-ring h-9 w-full rounded-lg border px-3 outline-none"
          value={text}
          maxLength={100}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={props.onClose}>
            {S.cancel}
          </Button>
          <Button type="submit" size="sm" disabled={!ok}>
            {S.renameSave}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
