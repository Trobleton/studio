import React from 'react';
import { cn } from '../../lib/utils';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'h-7 rounded-md border border-[var(--border)] bg-[var(--bg-0)] px-2 text-xs text-[var(--text-0)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)] outline-none transition-colors placeholder:text-[var(--text-2)] focus:border-[var(--accent)] disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'h-7 rounded-md border border-[var(--border)] bg-[var(--bg-0)] px-2 text-xs text-[var(--text-0)] outline-none transition-colors focus:border-[var(--accent)] cursor-pointer disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Select.displayName = 'Select';
