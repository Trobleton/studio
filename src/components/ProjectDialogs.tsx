import React from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, FolderInput, Save, XCircle } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { fileNameOf, formatBytes } from '../lib/projectSession';
import type { ProjectCopyRow, ProjectExternalScan } from '../types/kohada';

const row: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  fontSize: 11.5,
  padding: '5px 8px',
  borderRadius: 4,
  background: 'var(--bg-0)',
  border: '1px solid var(--border)',
  alignItems: 'flex-start',
};

const list: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  maxHeight: '38vh',
  overflowY: 'auto',
};

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

export function UnsavedChangesDialog({
  title,
  reason,
  hasProject,
  onChoose,
}: {
  title: string;
  reason: string;
  hasProject: boolean;
  onChoose: (choice: UnsavedChoice) => void;
}) {
  return createPortal(
    <Dialog open onClose={() => onChoose('cancel')} className="w-[440px]">
      <div data-testid="unsaved-dialog" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="flex items-center gap-2 text-[15px] font-bold">
          <AlertTriangle size={16} color="#f59e0b" />
          Save changes to "{title || 'Untitled Show'}"?
        </h3>
        <p className="text-[12px] text-[var(--text-1)]">
          {reason} Your changes will be lost if you don't save them.
          {!hasProject && ' This show has no project folder yet, so Save will ask where to put it.'}
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <Button data-testid="unsaved-cancel" onClick={() => onChoose('cancel')}>
            Cancel
          </Button>
          <Button variant="destructive" data-testid="unsaved-discard" onClick={() => onChoose('discard')}>
            Don't save
          </Button>
          <Button variant="primary" data-testid="unsaved-save" autoFocus onClick={() => onChoose('save')}>
            <Save size={13} />
            {hasProject ? 'Save' : 'Save As…'}
          </Button>
        </div>
      </div>
    </Dialog>,
    document.body
  );
}

export function CollectFilesDialog({
  scan,
  projectDir,
  busy,
  onCollect,
  onClose,
}: {
  scan: ProjectExternalScan;
  projectDir: string;
  busy: boolean;
  onCollect: () => void;
  onClose: () => void;
}) {
  const present = scan.files.filter((file) => file.exists);
  return createPortal(
    <Dialog open onClose={busy ? undefined : onClose} className="w-[560px]">
      <div data-testid="collect-dialog" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="flex items-center gap-2 text-[15px] font-bold">
          <FolderInput size={16} color="var(--accent)" />
          Collect files into project
        </h3>
        <p className="text-[12px] text-[var(--text-1)]" data-testid="collect-summary">
          {scan.files.length} audio file{scan.files.length === 1 ? '' : 's'} used by this show{' '}
          {scan.files.length === 1 ? 'is' : 'are'} outside the project folder.{' '}
          {present.length > 0
            ? `Collecting copies ${present.length} file${present.length === 1 ? '' : 's'} (${formatBytes(scan.totalBytes)}) into the project's audio folder and points the songs at the copies. The originals are not touched.`
            : 'None of them can be found, so there is nothing to copy.'}
          {scan.missing > 0 &&
            ` ${scan.missing} file${scan.missing === 1 ? ' is' : 's are'} missing and will be left as ${scan.missing === 1 ? 'it is' : 'they are'}.`}
        </p>
        <div style={list}>
          {scan.files.map((file) => (
            <div key={file.path} style={{ ...row, borderColor: file.exists ? 'var(--border)' : 'rgba(244,63,94,0.4)' }}>
              {file.exists ? (
                <CheckCircle2 size={13} color="#10b981" style={{ flexShrink: 0, marginTop: 1 }} />
              ) : (
                <XCircle size={13} color="#f43f5e" style={{ flexShrink: 0, marginTop: 1 }} />
              )}
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <b>{file.songs.join(', ')}</b>
                <span style={{ color: 'var(--text-1)' }}>
                  {' '}
                  — {file.exists ? formatBytes(file.bytes) : 'MISSING'} — {file.path}
                </span>
              </span>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>
          Into: {projectDir}\audio
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <Button data-testid="collect-skip" onClick={onClose} disabled={busy}>
            Not now
          </Button>
          <Button
            variant="primary"
            data-testid="collect-confirm"
            onClick={onCollect}
            disabled={busy || present.length === 0}
          >
            <FolderInput size={13} />
            {busy ? 'Copying…' : `Copy ${present.length} file${present.length === 1 ? '' : 's'}`}
          </Button>
        </div>
      </div>
    </Dialog>,
    document.body
  );
}

const STATUS_TEXT: Record<ProjectCopyRow['status'], string> = {
  copied: 'Copied',
  reused: 'Already in the project (identical file reused)',
  missing: 'MISSING: source file not found',
  failed: 'FAILED',
};

export function CopyReportDialog({
  heading,
  rows,
  note,
  onClose,
}: {
  heading: string;
  rows: ProjectCopyRow[];
  note?: string;
  onClose: () => void;
}) {
  const problems = rows.filter((r) => r.status === 'missing' || r.status === 'failed');
  return createPortal(
    <Dialog open onClose={onClose} className="w-[560px]">
      <div data-testid="copy-report" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="flex items-center gap-2 text-[15px] font-bold">
          {problems.length ? (
            <AlertTriangle size={16} color="#f59e0b" />
          ) : (
            <CheckCircle2 size={16} color="#10b981" />
          )}
          {heading}
        </h3>
        <p className="text-[12px] text-[var(--text-1)]" data-testid="copy-report-summary">
          {rows.length - problems.length} of {rows.length} song{rows.length === 1 ? '' : 's'} now use audio
          inside the project.
          {problems.length > 0 &&
            ` ${problems.length} could not be collected and still point${problems.length === 1 ? 's' : ''} at the original location.`}
          {note ? ` ${note}` : ''}
        </p>
        <div style={list}>
          {rows.map((r, index) => {
            const bad = r.status === 'missing' || r.status === 'failed';
            return (
              <div
                key={`${r.songId}-${index}`}
                data-testid={`copy-row-${r.status}`}
                style={{ ...row, borderColor: bad ? 'rgba(244,63,94,0.4)' : 'var(--border)' }}
              >
                {bad ? (
                  <XCircle size={13} color="#f43f5e" style={{ flexShrink: 0, marginTop: 1 }} />
                ) : (
                  <CheckCircle2 size={13} color="#10b981" style={{ flexShrink: 0, marginTop: 1 }} />
                )}
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <b>{r.title}</b>
                  <span style={{ color: bad ? '#fda4af' : 'var(--text-1)' }}>
                    {' '}
                    — {STATUS_TEXT[r.status]}
                    {r.status === 'failed' && r.error ? `: ${r.error}` : ''}
                    {r.renamed && r.dest ? ` as "${fileNameOf(r.dest)}" (a different file already had the name)` : ''}
                  </span>
                  <div style={{ color: 'var(--text-1)', fontSize: 10.5 }}>{r.source}</div>
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <Button variant="primary" data-testid="copy-report-close" onClick={onClose}>
            OK
          </Button>
        </div>
      </div>
    </Dialog>,
    document.body
  );
}
