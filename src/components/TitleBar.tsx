import React, { useEffect, useState } from 'react';
import { Minus, Square, Copy, X, Zap } from 'lucide-react';

const TAB_LABELS: Record<string, string> = {
  editor: 'Timeline Editor',
  launcher: 'Saved Shows',
  midi: 'MIDI Setup',
};

export interface TitleBarProps {
  activeTab: string;
  showTitle?: string;
  /** Unsaved changes in the open show. */
  dirty?: boolean;
  /** Project folder of the open show, when it has one. */
  projectDir?: string | null;
  /** Shown as a small clickable notice (e.g. cues to review after replacing audio). */
  reviewNotice?: string;
  onClearReview?: () => void;
}

export default function TitleBar({
  activeTab,
  showTitle,
  dirty,
  projectDir,
  reviewNotice,
  onClearReview,
}: TitleBarProps) {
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
        <span
          className="window-titlebar-context"
          title={projectDir ? `${contextLabel}\n${projectDir}` : contextLabel}
          data-testid="titlebar-context"
          data-dirty={dirty ? 'true' : 'false'}
        >
          {dirty && (
            <span aria-label="Unsaved changes" title="Unsaved changes (Ctrl+S to save)" style={{ color: 'var(--accent)', marginRight: 5 }}>
              ●
            </span>
          )}
          {contextLabel}
          {activeTab === 'editor' && projectDir !== undefined && (
            <span style={{ opacity: 0.6, marginLeft: 8, fontWeight: 400 }} data-testid="titlebar-project">
              {projectDir ? `— ${projectDir}` : '— not saved to a project folder'}
            </span>
          )}
        </span>
        {reviewNotice && (
          <button
            type="button"
            data-testid="review-notice"
            onClick={onClearReview}
            title="Click once you have checked this song's cues against the new audio"
            style={{
              marginLeft: 10,
              padding: '1px 8px',
              borderRadius: 4,
              fontSize: 11,
              border: '1px solid rgba(245, 158, 11, 0.5)',
              background: 'rgba(245, 158, 11, 0.14)',
              color: '#fde68a',
              cursor: 'pointer',
              WebkitAppRegion: 'no-drag',
            } as React.CSSProperties}
          >
            ⚠ {reviewNotice} · Mark reviewed
          </button>
        )}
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
