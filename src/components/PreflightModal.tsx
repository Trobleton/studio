import React from 'react';
import { X, ShieldCheck, AlertTriangle, XCircle, Info, Wrench, Play } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import type { PreflightIssue, ValidationResult } from '../lib/showValidator';

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const t = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${t}`;
}

export interface PreflightModalProps {
  report: ValidationResult | null;
  onJumpToTime?: (time: number) => void;
  onFixIssue?: (issue: PreflightIssue) => void;
  onFixAll?: () => void;
  onClose: () => void;
}

export default function PreflightModal({
  report,
  onJumpToTime,
  onFixIssue,
  onFixAll,
  onClose,
}: PreflightModalProps) {
  const fixableCount = (report?.issues || []).filter((i) => i.fixable && !i.fixAlone).length;

  return (
    <Dialog open onClose={onClose} className="w-[620px]">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-bold">
              <ShieldCheck size={17} color={report?.ok ? '#10b981' : report?.errors ? '#f43f5e' : '#f59e0b'} />
              Show Preflight Safety Check
            </h3>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-1)]">
              Verifies toggle pairings (BLACKOUT / WHITE / Mutes), breakdown SNAP pre-rolls, cue collisions, and clean setlist starts.
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X size={14} />
          </Button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', maxHeight: '54vh' }}>
          {(!report?.issues || report.issues.length === 0) ? (
            <div
              style={{
                padding: '22px 16px',
                borderRadius: 10,
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#86efac',
                textAlign: 'center',
                fontWeight: 600,
              }}
            >
              All checks passed — your show is stage-ready for Kohada LX!
            </div>
          ) : (
            report.issues.map((issue) => {
              const color =
                issue.severity === 'error'
                  ? '#f43f5e'
                  : issue.severity === 'warning'
                  ? '#f59e0b'
                  : '#38bdf8';
              const Icon =
                issue.severity === 'error'
                  ? XCircle
                  : issue.severity === 'warning'
                  ? AlertTriangle
                  : Info;

              return (
                <div
                  key={issue.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 6,
                    background: 'var(--bg-0)',
                    border: `1px solid ${color}44`,
                    borderLeft: `3px solid ${color}`,
                  }}
                >
                  <div style={{ display: 'flex', gap: 9, minWidth: 0 }}>
                    <Icon size={16} color={color} style={{ flexShrink: 0, marginTop: 2 }} />
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-0)' }}>{issue.title}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2, lineHeight: 1.4 }}>
                        {issue.detail}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        onJumpToTime?.(issue.time);
                        onClose();
                      }}
                      title="Jump playhead to this timestamp"
                    >
                      <Play size={10} />
                      {fmtTime(issue.time)}
                    </button>
                    {issue.fixable && (
                      <button
                        className="btn btn-sm btn-emerald"
                        onClick={() => onFixIssue?.(issue)}
                        title={issue.fixAlone ? 'Fix this issue. It changes the lights, so Auto-Fix All leaves it to you' : 'Automatically fix this issue'}
                      >
                        <Wrench size={11} />
                        Fix
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border)]">
          <div className="flex items-center gap-1.5">
            <Badge variant={report?.errors ? 'destructive' : 'muted'}>{report?.errors || 0} errors</Badge>
            <Badge variant={report?.warnings ? 'warning' : 'muted'}>{report?.warnings || 0} warnings</Badge>
            <Badge variant="muted">{report?.infos || 0} tips</Badge>
          </div>
          <div className="flex gap-2">
            {fixableCount > 0 && (
              <Button variant="success" onClick={onFixAll}>
                <Wrench size={13} />
                Auto-Fix All ({fixableCount})
              </Button>
            )}
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
    </Dialog>
  );
}
