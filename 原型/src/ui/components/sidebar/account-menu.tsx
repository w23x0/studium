// 左栏底部的“设置”菜单：用量（当前项目）、内核与连接、外观、语言；模型、思考强度与额度在对话输入区。
// MinerU 密钥：临时入口，填了写进 书库处理/.env（PDF 导入要用）。没做的（退出登录）不摆出来。
import { useEffect, useState } from 'react';
import {
  BarChart3Icon,
  ChevronsUpDownIcon,
  GlobeIcon,
  KeyRoundIcon,
  SunMoonIcon,
  SettingsIcon,
} from 'lucide-react';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from '@/components/ui/menu';
import { ModelSettingsDialog } from '../model/settings.tsx';
import { UsagePanel } from '../usage/usage-panel.tsx';
import { api } from '../../api.ts';
import { useTheme, type Theme } from '../../theme.ts';
import { W } from '../../wording.ts';

const S = W.sidebar;

const THEMES: Theme[] = ['system', 'light', 'dark'];

/** MinerU 密钥设了没有（还在问时为空），与改它的函数（手机版设置页也用）。 */
export function useMineru(): [boolean | undefined, () => void] {
  const [mineru, setMineru] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    api
      .mineruToken()
      .then((r) => setMineru(r.set))
      .catch((e: unknown) => {
        console.error('读 MinerU 密钥状态失败：', e);
      });
  }, []);
  const edit = () => {
    const t = window.prompt(S.mineruPrompt);
    if (t === null) return;
    api
      .setMineruToken(t)
      .then((r) => setMineru(r.set))
      .catch((e: unknown) => {
        console.error('存 MinerU 密钥失败：', e);
        window.alert(e instanceof Error ? e.message : String(e));
      });
  };
  return [mineru, edit];
}

export function AccountMenu(props: {
  projectId: string | undefined;
  onOpenChat: (id: string) => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [mineru, editMineru] = useMineru();
  return (
    <>
      <Menu>
        <MenuTrigger
          data-testid="account-menu"
          aria-label={S.accountMenu}
          className="text-sidebar-foreground/80 hover:bg-sidebar-row-hover hover:text-sidebar-foreground data-popup-open:bg-sidebar-row-hover flex h-8 w-full items-center gap-2 rounded-(--control-radius) px-2.5 text-left text-sm"
        >
          <SettingsIcon className="text-muted-foreground size-4" />
          <span className="flex-1 truncate">设置</span>
          <ChevronsUpDownIcon className="text-muted-foreground size-3.5" />
        </MenuTrigger>
        <MenuContent side="top" align="start" className="min-w-56">
          {props.projectId !== undefined && (
            <MenuItem data-testid="open-usage" onClick={() => setUsageOpen(true)}>
              <BarChart3Icon />
              <span>{W.usage.open}</span>
            </MenuItem>
          )}
          <MenuItem onClick={() => setSettingsOpen(true)}>
            <SettingsIcon />
            <span>内核与连接</span>
          </MenuItem>
          <MenuSubmenu>
            <MenuSubmenuTrigger data-testid="theme-menu">
              <SunMoonIcon />
              <span className="flex-1">{S.theme}</span>
              <span className="text-muted-foreground text-xs">{S.themes[theme]}</span>
            </MenuSubmenuTrigger>
            <MenuContent side="right" align="start">
              <MenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
                {THEMES.map((t) => (
                  <MenuRadioItem key={t} value={t}>
                    {S.themes[t]}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </MenuSubmenu>
          <MenuItem onClick={editMineru}>
            <KeyRoundIcon />
            <span className="flex-1">{S.mineru}</span>
            {mineru !== undefined && (
              <span className="text-muted-foreground text-xs">
                {mineru ? S.mineruSet : S.mineruUnset}
              </span>
            )}
          </MenuItem>
          <MenuSubmenu>
            <MenuSubmenuTrigger>
              <GlobeIcon />
              <span className="flex-1">{S.language}</span>
              <span className="text-muted-foreground text-xs">{S.chinese}</span>
            </MenuSubmenuTrigger>
            <MenuContent side="right" align="start">
              <MenuRadioGroup value="zh">
                <MenuRadioItem value="zh">{S.chinese}</MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </MenuSubmenu>
        </MenuContent>
      </Menu>
      {settingsOpen && <ModelSettingsDialog onClose={() => setSettingsOpen(false)} />}
      {usageOpen && props.projectId !== undefined && (
        <UsagePanel
          projectId={props.projectId}
          onOpen={(id) => {
            setUsageOpen(false);
            props.onOpenChat(id);
          }}
          onClose={() => setUsageOpen(false)}
        />
      )}
    </>
  );
}
