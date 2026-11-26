// 下拉菜单：照 T3 Code 的 components/ui/menu.tsx（MIT）的样子，底层 @base-ui/react/menu。
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { CheckIcon, ChevronRightIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const Menu = MenuPrimitive.Root;
const MenuTrigger = MenuPrimitive.Trigger;
const MenuSubmenu = MenuPrimitive.SubmenuRoot;
const MenuRadioGroup = MenuPrimitive.RadioGroup;

function MenuContent({
  className,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.Popup> &
  Pick<ComponentProps<typeof MenuPrimitive.Positioner>, 'side' | 'align' | 'sideOffset'>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-[60] outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          className={cn(
            'dropdown-glass text-popover-foreground relative flex min-w-40 origin-(--transform-origin) rounded-lg text-sm shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none transition-[scale,opacity] duration-100 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]',
            className,
          )}
          {...props}
        >
          <div className="max-h-(--available-height) w-full overflow-y-auto p-1">{children}</div>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

const ITEM =
  "flex min-h-7 cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1 text-sm text-foreground outline-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-60 [&>svg]:-mx-0.5 [&>svg]:shrink-0 [&>svg:not([class*='size-'])]:size-4 [&>svg:not([class*='text-'])]:text-muted-foreground";

function MenuItem({
  className,
  destructive,
  ...props
}: ComponentProps<typeof MenuPrimitive.Item> & { destructive?: boolean }) {
  return (
    <MenuPrimitive.Item
      className={cn(
        ITEM,
        destructive === true &&
          'text-destructive-foreground [&>svg:not([class*=text-])]:text-current',
        className,
      )}
      {...props}
    />
  );
}

function MenuSubmenuTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.SubmenuTrigger>) {
  return (
    <MenuPrimitive.SubmenuTrigger
      className={cn(ITEM, 'data-popup-open:bg-accent', className)}
      {...props}
    >
      {children}
      <ChevronRightIcon className="text-muted-foreground ms-auto size-3.5" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function MenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem className={cn(ITEM, 'relative pe-7', className)} {...props}>
      {children}
      <MenuPrimitive.RadioItemIndicator className="absolute end-2 flex">
        <CheckIcon className="size-3.5" />
      </MenuPrimitive.RadioItemIndicator>
    </MenuPrimitive.RadioItem>
  );
}

function MenuSeparator({ className }: { className?: string }) {
  return <MenuPrimitive.Separator className={cn('bg-border mx-1 my-1 h-px', className)} />;
}

function MenuLabel({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('text-muted-foreground px-2 pt-1.5 pb-1 text-xs font-medium', className)}
      {...props}
    />
  );
}

export {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
};
