import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-semibold transition-all duration-150 select-none cursor-pointer disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]',
  {
    variants: {
      variant: {
        default:
          'bg-[var(--bg-2)] text-[var(--text-0)] border border-[var(--border)] shadow-xs hover:bg-[var(--bg-3)] hover:border-[var(--border-hi)]',
        primary:
          'bg-gradient-to-b from-[var(--btn-primary-start)] to-[var(--btn-primary-end)] text-white border border-[var(--btn-primary-border)] shadow-sm hover:brightness-110',
        secondary:
          'bg-[var(--bg-3)] text-[var(--text-0)] border border-[var(--border-hi)] hover:brightness-110',
        ghost:
          'bg-transparent text-[var(--text-1)] border border-transparent hover:bg-[var(--bg-2)] hover:text-[var(--text-0)]',
        destructive:
          'bg-rose-500/15 text-rose-300 border border-rose-500/40 hover:bg-rose-500/25 hover:text-white',
        success:
          'bg-emerald-600/20 text-emerald-300 border border-emerald-500/45 hover:bg-emerald-600/30 hover:text-white',
        daw:
          'bg-[var(--bg-0)] text-[var(--text-0)] border border-[var(--border)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-[var(--bg-2)] hover:border-[var(--border-hi)]',
      },
      size: {
        default: 'h-7 px-2.5 py-1',
        sm: 'h-6 px-2 text-[11px]',
        lg: 'h-9 px-4 text-[13px]',
        icon: 'h-7 w-7 p-0',
        'icon-sm': 'h-6 w-6 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
);
Button.displayName = 'Button';
