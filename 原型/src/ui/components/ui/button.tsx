// 按钮：照 T3 Code 的 components/ui/button.tsx（MIT）删减。底层 @base-ui/react 的 useRender。
import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
  "[--control-icon-color:currentColor] relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[var(--control-radius)] border text-sm font-medium outline-none transition-[box-shadow,scale,background-color,color] [&:active:not([aria-haspopup]):not(:disabled)]:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 [&_svg:not([class*='text-'])]:text-[var(--control-icon-color)] [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: { size: 'default', variant: 'default' },
    variants: {
      size: {
        default: 'h-8 px-[calc(--spacing(3)-1px)]',
        xs: "h-6 gap-1.5 px-[calc(--spacing(2)-1px)] text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: 'h-7 gap-1.5 px-[calc(--spacing(2.5)-1px)] text-[0.8125rem]',
        lg: 'h-9 px-[calc(--spacing(3.5)-1px)]',
        icon: 'size-8',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3.5",
        'icon-sm': 'size-7',
        'icon-lg': 'size-9',
      },
      variant: {
        default:
          'border-primary bg-primary text-primary-foreground shadow-xs shadow-primary/24 not-disabled:inset-shadow-[0_1px_rgb(255_255_255/16%)] hover:bg-primary/90',
        destructive:
          'border-destructive bg-destructive text-white shadow-xs shadow-destructive/24 not-disabled:inset-shadow-[0_1px_rgb(255_255_255/16%)] hover:bg-destructive/90',
        outline:
          '[--control-icon-color:var(--muted-foreground)] border-input bg-popover text-foreground shadow-xs/5 hover:bg-accent/50 dark:bg-input/30 dark:hover:bg-input/60',
        secondary: 'border-transparent bg-secondary text-foreground hover:bg-accent',
        ghost:
          '[--control-icon-color:var(--muted-foreground)] border-transparent text-foreground hover:bg-accent data-popup-open:bg-accent',
        'ghost-muted':
          'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground',
        link: 'border-transparent text-info-foreground underline-offset-4 hover:underline',
      },
    },
  },
);

type ButtonProps = useRender.ComponentProps<'button'> & VariantProps<typeof buttonVariants>;

function Button({ className, variant, size, render, ...props }: ButtonProps) {
  const defaultProps = {
    className: cn(buttonVariants({ className, size, variant })),
    'data-slot': 'button',
    type: render ? undefined : ('button' as const),
  };
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(defaultProps, props),
    render,
  });
}

export { Button, buttonVariants };
