import React, { useState, useCallback, useEffect } from 'react';

/**
 * Persists a numeric layout dimension in localStorage with min/max clamping.
 */
export function usePersistedSize(key, defaultValue, min, max) {
  const [size, setSize] = useState(() => {
    try {
      const raw = window.localStorage.getItem(`kss_size_${key}`);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return Math.max(min, Math.min(max, parsed));
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultValue;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(`kss_size_${key}`, String(Math.round(size)));
    } catch {
      // ignore storage errors
    }
  }, [key, size]);

  const clampAndSet = useCallback(
    (next) => {
      setSize((prev) => {
        const val = typeof next === 'function' ? next(prev) : next;
        return Math.max(min, Math.min(max, val));
      });
    },
    [min, max]
  );

  const reset = useCallback(() => setSize(defaultValue), [defaultValue]);

  return [size, clampAndSet, reset];
}

/**
 * Draggable splitter handle for resizing UI panels & sections.
 * direction="horizontal" -> vertical bar dragged left/right (col-resize)
 * direction="vertical"   -> horizontal bar dragged up/down (row-resize)
 * invert={true}          -> dragging left/up increases size (for right/bottom docked panels)
 */
export default function ResizeHandle({
  direction = 'horizontal',
  onDelta,
  onReset,
  invert = false,
  title,
  className = '',
  style,
}) {
  const [dragging, setDragging] = useState(false);

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    let lastPos = direction === 'horizontal' ? e.clientX : e.clientY;
    setDragging(true);
    document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const onMove = (me) => {
      const curr = direction === 'horizontal' ? me.clientX : me.clientY;
      const rawDelta = curr - lastPos;
      if (rawDelta !== 0) {
        lastPos = curr;
        onDelta?.(invert ? -rawDelta : rawDelta);
      }
    };

    const onUp = () => {
      setDragging(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const isHoriz = direction === 'horizontal';

  return (
    <div
      className={`resize-handle ${isHoriz ? 'resize-handle-h' : 'resize-handle-v'} ${
        dragging ? 'dragging' : ''
      } ${className}`}
      style={style}
      onMouseDown={handleMouseDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset?.();
      }}
      title={
        title ||
        `Drag to resize${onReset ? ' · Double-click to reset' : ''}`
      }
    >
      <div className="resize-handle-grip" />
    </div>
  );
}
