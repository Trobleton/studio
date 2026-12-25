import React, { useEffect, useState } from 'react';
import { Minus, Square, Copy, X, Zap } from 'lucide-react';

const TAB_LABELS = {
  editor: 'Timeline Editor',
  launcher: 'Saved Shows',
  midi: 'MIDI Setup',
};

export default function TitleBar({ activeTab, showTitle }) {
  const [isMaximized, setIsMaximized] = useState(false);
  const hasWindowControls = Boolean(window.kohadaAPI?.windowClose);

  useEffect(() => {
    const api = window.kohadaAPI;
    if (!api?.windowIsMaximized) return undefined;

    let mounted = true;
    api.windowIsMaximized().then((max) => {
      if (mounted) setIsMaximized(Boolean(max));
    }).catch(() => {});

    const unsubscribe = api.onWindowMaximizedChange?.((max) => {
      setIsMaximized(Boolean(max));
    });

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, []);

  const contextLabel =
    activeTab === 'editor'
      ? showTitle?.trim() || 'Untitled Show'
      : TAB_LABELS[activeTab] || 'Studio';

  const handleMinimize = () => {
    window.kohadaAPI?.windowMinimize?.();
  };

  const handleToggleMaximize = async () => {
    const next = await window.kohadaAPI?.windowToggleMaximize?.();
    if (typeof next === 'boolean') setIsMaximized(next);
  };

  const handleClose = () => {
    window.kohadaAPI?.windowClose?.();
  };

  return (
    <header className="window-titlebar">
      <div className="window-titlebar-left">
        <div className="window-titlebar-brand-slot" aria-hidden="true">
          <span className="window-brand-badge">
            <Zap size={12} strokeWidth={2.25} />
          </span>
        </div>
        <span className="window-titlebar-title">Kohada Show Studio</span>
        <span className="window-titlebar-sep" aria-hidden="true" />
        <span className="window-titlebar-context" title={contextLabel}>
          {contextLabel}
        </span>
      </div>

      {hasWindowControls && (
        <div className="window-controls">
          <button
            type="button"
            className="window-ctrl-btn"
            onClick={handleMinimize}
            title="Minimize"
            aria-label="Minimize window"
          >
            <Minus size={13} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="window-ctrl-btn"
            onClick={handleToggleMaximize}
            title={isMaximized ? 'Restore' : 'Maximize'}
            aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
          >
            {isMaximized ? (
              <Copy size={11} strokeWidth={1.6} style={{ transform: 'scaleX(-1)' }} />
            ) : (
              <Square size={11} strokeWidth={1.6} />
            )}
          </button>
          <button
            type="button"
            className="window-ctrl-btn close"
            onClick={handleClose}
            title="Close"
            aria-label="Close window"
          >
            <X size={13} strokeWidth={1.6} />
          </button>
        </div>
      )}
    </header>
  );
}
