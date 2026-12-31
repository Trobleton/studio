import React from 'react';
import { cn } from '../../lib/utils';

/**
 * React Bits–style AnimatedContent (https://reactbits.dev/animations/animated-content)
 * Smooth, spring-like entrance animation respecting prefers-reduced-motion.
 */
export interface AnimatedContentProps extends React.HTMLAttributes<HTMLDivElement> {
  delay?: number;
}

export default function AnimatedContent({
  children,
  className = '',
  delay = 0,
  style,
  ...props
}: AnimatedContentProps) {
  return (
    <div
      className={cn('rb-animated-enter', className)}
      style={{
        animationDelay: delay ? `${delay}ms` : undefined,
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}
