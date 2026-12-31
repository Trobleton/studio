import React from 'react';
import { Toaster as Sonner } from 'sonner';
import {
  CircleCheck,
  Info,
  Loader2,
  OctagonX,
  TriangleAlert,
} from 'lucide-react';

export function Toaster({ ...props }: React.ComponentProps<typeof Sonner>) {
  return (
    <Sonner
      theme="dark"
      position="bottom-right"
      offset={16}
      gap={8}
      visibleToasts={4}
      duration={2800}
      className="toaster group"
      icons={{
        success: <CircleCheck className="size-4 text-emerald-400" />,
        info: <Info className="size-4 text-sky-400" />,
        warning: <TriangleAlert className="size-4 text-amber-400" />,
        error: <OctagonX className="size-4 text-rose-400" />,
        loading: <Loader2 className="size-4 animate-spin text-sky-400" />,
      }}
      style={
        {
          '--normal-bg': 'var(--bg-2)',
          '--normal-text': 'var(--text-0)',
          '--normal-border': 'var(--border-hi)',
          '--border-radius': '8px',
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            'group toast !bg-[var(--bg-2)] !text-[var(--text-0)] !border !border-[var(--border-hi)] !shadow-[0_10px_28px_rgba(0,0,0,0.55)] !text-[12.5px] !font-medium !py-2.5 !px-3.5',
          title: '!font-semibold !text-[var(--text-0)]',
          description: '!text-[var(--text-1)] !text-[11.5px]',
          actionButton:
            '!bg-[var(--btn-primary-start)] !text-white !font-semibold !text-[11px]',
          cancelButton:
            '!bg-[var(--bg-3)] !text-[var(--text-1)] !font-semibold !text-[11px]',
        },
      }}
      {...props}
    />
  );
}
