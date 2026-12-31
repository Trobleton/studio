import React from 'react';
import { cn } from '../../lib/utils';

/**
 * React Bits–style ShinyText (https://reactbits.dev/text-animations/shiny-text)
 * Subtle metallic sheen sweep for studio headings and live-ready badges.
 */
export interface ShinyTextProps {
  text: string;
  disabled?: boolean;
  speed?: number;
  className?: string;
}

export default function ShinyText({
  text,
  disabled = false,
  speed = 4.5,
  className = '',
}: ShinyTextProps) {
  return (
    <span
      className={cn('rb-shiny-text', disabled && 'rb-shiny-disabled', className)}
      style={{ animationDuration: `${speed}s` }}
    >
      {text}
    </span>
  );
}
