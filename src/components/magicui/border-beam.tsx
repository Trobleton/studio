import React from 'react';
import { cn } from '../../lib/utils';

/**
 * Magic UI-style animated BorderBeam overlay.
 * Place inside any `relative overflow-hidden` container.
 */
export interface BorderBeamProps {
  className?: string;
  duration?: number;
  colorFrom?: string;
  colorTo?: string;
  borderWidth?: number;
}

export function BorderBeam({
  className,
  duration = 5,
  colorFrom = '#38bdf8',
  colorTo = '#a855f7',
  borderWidth = 1.5,
}: BorderBeamProps) {
  return (
    <div
      aria-hidden="true"
      className={cn('pointer-events-none absolute inset-0 rounded-[inherit]', className)}
      style={{
        padding: borderWidth,
        WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
        WebkitMaskComposite: 'xor',
        maskComposite: 'exclude',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: '-100%',
          background: `conic-gradient(from 0deg, transparent 0deg, transparent 280deg, ${colorFrom} 325deg, ${colorTo} 355deg, transparent 360deg)`,
          animation: `magicBorderBeamSpin ${duration}s linear infinite`,
        }}
      />
    </div>
  );
}
