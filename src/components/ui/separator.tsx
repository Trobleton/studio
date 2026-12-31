import React from 'react';
import { cn } from '../../lib/utils';

export interface SeparatorProps {
  orientation?: 'vertical' | 'horizontal';
  className?: string;
}

export function Separator({ orientation = 'vertical', className }: SeparatorProps) {
  return (
    <div
      role="separator"
      className={cn(
        'shrink-0 bg-[var(--border)]',
        orientation === 'vertical' ? 'h-4 w-px mx-0.5' : 'h-px w-full my-1',
        className
      )}
    />
  );
}
