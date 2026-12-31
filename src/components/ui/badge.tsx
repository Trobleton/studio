import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide transition-colors border',
  {
    variants: {
      variant: {
        default: 'bg-[var(--bg-2)] text-[var(--text-0)] border-[var(--border)]',
        accent: 'bg-[var(--bg-3)] text-[var(--accent)] border-[var(--border-hi)]',
        success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
        warning: 'bg-amber-500/15 text-amber-200 border-amber-500/45',
        destructive: 'bg-rose-500/15 text-rose-300 border-rose-500/45',
        muted: 'bg-[var(--bg-0)] text-[var(--text-1)] border-[var(--border)]',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
