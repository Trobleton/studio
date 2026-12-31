import React from 'react';
import { cn } from '../../lib/utils';

export interface DialogProps {
  open: boolean;
  onClose?: () => void;
  children?: React.ReactNode;
  className?: string;
}

export function Dialog({ open, onClose, children, className }: DialogProps) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/72 backdrop-blur-[3px] p-3 overscroll-contain"
      onClick={onClose}
    >
      <div
        className={cn(
          'rb-animated-enter flex flex-col gap-3 rounded-[10px] border border-[var(--border-hi)] bg-[var(--bg-1)] p-4 text-[var(--text-0)] shadow-2xl max-w-[94vw] max-h-[88vh] overflow-y-auto overscroll-contain',
          className
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
