import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  FolderOpen,
  Loader2,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/badge';
import { cn } from '../lib/utils';
import {
  isPlaylistDownloadSupported,
  isPlaylistRunActive,
  rememberPlaylistDestination,
  setPlaylistDialogVisible,
  usePlaylistDownload,
} from '../lib/playlistDownloadStore';
import { useProjectContext } from '../lib/projectSession';
import type { PlaylistCheckResult, PlaylistDownloadState, PlaylistTrackResult } from '../types/kohada';

function countTracks(tracks: PlaylistTrackResult[]) {
  const counts = { downloaded: 0, skipped: 0, renamed: 0, failed: 0, pending: 0 };
  for (const t of tracks) {
    if (t.status === 'downloaded') counts.downloaded++;
    else if (t.status === 'skipped') counts.skipped++;
    else if (t.status === 'renamed') counts.renamed++;
    else if (t.status === 'failed') counts.failed++;
    else counts.pending++;
  }
  return counts;
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ProgressBar({ percent, color }: { percent: number | null; color?: string }) {
  const indeterminate = percent === null;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(percent)}
      style={{
        height: 6,
        borderRadius: 3,
        background: 'var(--bg-0)',
        border: '1px solid var(--border)',
        overflow: 'hidden',
      }}
    >
      <div
        className={indeterminate ? 'animate-pulse' : undefined}
        style={{
          height: '100%',
          width: `${indeterminate ? 100 : Math.max(0, Math.min(100, percent))}%`,
          background: color || 'var(--accent)',
          opacity: indeterminate ? 0.35 : 1,
          transition: 'width 0.2s ease',
        }}
      />
    </div>
  );
}

const fieldLabel: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--text-1)',
  marginBottom: 4,
  display: 'block',
};

const panel: React.CSSProperties = {
  padding: '10px 12px',
  borderRadius: 6,
  background: 'var(--bg-0)',
  border: '1px solid var(--border)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

function RunProgress({ state }: { state: PlaylistDownloadState }) {
  const counts = countTracks(state.tracks);
  const settled = state.total - counts.pending;
  const current = state.current;
  const stageText =
    current?.stage === 'converting'
      ? 'converting to MP3…'
      : current?.stage === 'downloading' && current.percent !== null
        ? `${Math.round(current.percent)}%`
        : 'starting…';
  return (
    <div style={panel} data-testid="playlist-progress">
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700 }}>
        <Loader2 size={13} className="animate-spin" color="var(--accent)" />
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {state.phase === 'downloading' && state.playlistTitle
            ? `${state.playlistTitle} — ${state.message}`
            : state.message}
        </span>
      </div>

      {state.tool && (
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-1)', marginBottom: 4 }}>
            {state.tool.label}: {fmtMb(state.tool.received)}
            {state.tool.total ? ` of ${fmtMb(state.tool.total)}` : ''}
          </div>
          <ProgressBar
            percent={state.tool.total ? (state.tool.received / state.tool.total) * 100 : null}
          />
        </div>
      )}

      {state.total > 0 && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-1)',
              marginBottom: 4,
            }}
          >
            <span>
              {settled} of {state.total} tracks done
            </span>
            <span>
              {counts.downloaded} downloaded · {counts.skipped + counts.renamed} already there ·{' '}
              {counts.failed} failed
            </span>
          </div>
          <ProgressBar percent={(settled / state.total) * 100} color="#10b981" />
        </div>
      )}

      {current && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 11.5,
              marginBottom: 4,
            }}
          >
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <b>
                Track {current.index} of {state.total}
              </b>{' '}
              — {current.title}
            </span>
            <span style={{ color: 'var(--text-1)', flexShrink: 0 }}>{stageText}</span>
          </div>
          <ProgressBar percent={current.stage === 'downloading' ? current.percent : null} />
        </div>
      )}
    </div>
  );
}

function RunSummary({
  state,
  onUpdateTools,
  updating,
}: {
  state: PlaylistDownloadState;
  onUpdateTools: () => void;
  updating: boolean;
}) {
  const counts = countTracks(state.tracks);
  const failures = state.tracks.filter((t) => t.status === 'failed');
  const remarks = state.tracks.filter((t) => t.status === 'skipped' && t.reason);
  const isError = state.phase === 'error';
  const accent = isError ? '#f43f5e' : failures.length || state.phase === 'cancelled' ? '#f59e0b' : '#10b981';
  const Icon = isError ? XCircle : failures.length || state.phase === 'cancelled' ? AlertTriangle : CheckCircle2;

  return (
    <div style={{ ...panel, borderLeft: `3px solid ${accent}` }} data-testid="playlist-summary">
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <Icon size={15} color={accent} style={{ flexShrink: 0, marginTop: 1 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, overflowWrap: 'anywhere' }}>
            {isError ? state.error : state.message}
          </div>
          {state.playlistTitle && (
            <div style={{ fontSize: 11, color: 'var(--text-1)', marginTop: 2 }}>
              {state.playlistTitle} · {state.total} tracks
            </div>
          )}
        </div>
      </div>

      {isError && state.errorHelp.length > 0 && (
        <div style={{ fontSize: 11.5, color: 'var(--text-1)', lineHeight: 1.45 }}>
          <div style={{ fontWeight: 700, color: 'var(--text-0)' }}>What you can do:</div>
          <ul style={{ margin: '3px 0 0', paddingLeft: 18, listStyle: 'disc' }}>
            {state.errorHelp.map((line) => (
              <li key={line} style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>
                {line}
              </li>
            ))}
          </ul>
          <Button
            variant="default"
            size="sm"
            className="mt-2"
            onClick={() => void window.kohadaAPI?.openPlaylistToolsFolder?.()}
          >
            <FolderOpen size={11} />
            Open tools folder
          </Button>
        </div>
      )}

      {!isError && state.tracks.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={counts.downloaded ? 'success' : 'muted'}>{counts.downloaded} downloaded</Badge>
          <Badge variant="muted">{counts.skipped} already in folder</Badge>
          {counts.renamed > 0 && <Badge variant="accent">{counts.renamed} renamed</Badge>}
          <Badge variant={counts.failed ? 'destructive' : 'muted'}>{counts.failed} failed</Badge>
          {counts.pending > 0 && <Badge variant="warning">{counts.pending} not attempted</Badge>}
        </div>
      )}

      {state.notes.map((note) => (
        <div key={note} style={{ fontSize: 11, color: 'var(--text-1)' }}>
          {note}
        </div>
      ))}

      {failures.length > 0 && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-1)', marginBottom: 4 }}>
            Failed tracks
          </div>
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '26vh', overflowY: 'auto' }}
            data-testid="playlist-failures"
          >
            {failures.map((t) => (
              <div
                key={t.index}
                style={{
                  display: 'flex',
                  gap: 8,
                  fontSize: 11.5,
                  padding: '5px 8px',
                  borderRadius: 4,
                  background: 'var(--bg-1)',
                  border: '1px solid rgba(244, 63, 94, 0.3)',
                }}
              >
                <span style={{ fontWeight: 800, color: '#fda4af', flexShrink: 0 }}>#{t.index}</span>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <span style={{ fontWeight: 600 }}>{t.title}</span>
                  <span style={{ color: 'var(--text-1)' }}> — {t.reason || 'Failed'}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {remarks.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--text-1)', lineHeight: 1.45 }}>
          {remarks.slice(0, 5).map((t) => (
            <div key={t.index} style={{ overflowWrap: 'anywhere' }}>
              #{t.index} {t.title}: {t.reason}
            </div>
          ))}
          {remarks.length > 5 && <div>…and {remarks.length - 5} more kept under their old names.</div>}
        </div>
      )}

      {state.staleHint && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            fontSize: 11.5,
            padding: '7px 9px',
            borderRadius: 4,
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            color: '#fde68a',
          }}
        >
          <span>
            Some failures look like YouTube changed something. Updating yt-dlp usually fixes that — then
            press Download again to fetch only the missing tracks.
          </span>
          <Button variant="default" size="sm" onClick={onUpdateTools} disabled={updating}>
            <RefreshCw size={11} className={updating ? 'animate-spin' : undefined} />
            Update yt-dlp
          </Button>
        </div>
      )}
    </div>
  );
}

function PlaylistDownloadDialog({ onClose }: { onClose: () => void }) {
  const { ready, state, lastDestination, toolsDir } = usePlaylistDownload();
  const active = isPlaylistRunActive(state);
  const project = useProjectContext();
  const [url, setUrl] = useState('');
  const [destination, setDestination] = useState('');
  const [destinationTouched, setDestinationTouched] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<PlaylistCheckResult | null>(null);
  const [renameExisting, setRenameExisting] = useState(false);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    setPlaylistDialogVisible(true);
    return () => setPlaylistDialogVisible(false);
  }, []);

  // Pre-fill the folder with the one used last time; when reopened during a
  // run, show what that run is downloading.
  useEffect(() => {
    if (!ready) return;
    if (active && state && !url) setUrl(state.url);
    if (destinationTouched || destination) return;
    // With a project open its audio folder is the default every time the dialog
    // opens; another folder typed or browsed here only applies to this run.
    const initial = (active && state?.destination) || project.audioDir || lastDestination;
    if (initial) setDestination(initial);
  }, [ready, active, state, url, lastDestination, destination, destinationTouched, project.audioDir]);

  const saveProjectFirst = async () => {
    const audioDir = await project.requestSaveAs?.();
    if (audioDir) {
      setDestination(audioDir);
      setDestinationTouched(false);
      setFormError(null);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const api = window.kohadaAPI;

  const browse = async () => {
    const picked = await api?.pickPlaylistFolder?.(destination.trim() || undefined);
    if (picked) {
      setDestination(picked);
      setDestinationTouched(true);
      setFormError(null);
    }
  };

  const checkPlaylist = async () => {
    if (!api?.checkPlaylistDownload || active || checking || starting) return;
    setFormError(null);
    setChecking(true);
    try {
      const result = await api.checkPlaylistDownload({ url, destination });
      if (!result.ok) {
        setCheckResult(null);
        setFormError(result.error || 'Could not check the playlist.');
      } else {
        setCheckResult(result);
        setRenameExisting(!result.project && (result.wouldRename?.length ?? 0) > 0);
      }
    } catch (err) {
      setCheckResult(null);
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const start = async () => {
    if (!api?.startPlaylistDownload || active || starting || checking) return;
    setFormError(null);
    setStarting(true);
    try {
      const result = await api.startPlaylistDownload({ url, destination, renameExisting });
      if (!result.ok) setFormError(result.error || 'Could not start the download.');
      else {
        setCheckResult(null);
        rememberPlaylistDestination(destination.trim());
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const updateTools = async () => {
    if (!api?.updatePlaylistTools || updating) return;
    setUpdating(true);
    const pending = toast.loading('Checking for a newer yt-dlp…');
    try {
      const result = await api.updatePlaylistTools();
      if (result.ok) toast.success(result.message, { id: pending });
      else toast.error(result.message, { id: pending, duration: 12000 });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err), { id: pending });
    } finally {
      setUpdating(false);
    }
  };

  const finished = !!state && !active;
  const canStart = !active && !starting && url.trim().length > 0 && destination.trim().length > 0;

  return (
    <Dialog open onClose={onClose} className="w-[600px]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-bold">
            <CloudDownload size={17} color="var(--accent)" />
            Download YouTube Music Playlist
          </h3>
          <p className="mt-0.5 text-[11.5px] text-[var(--text-1)]">
            Saves every track as an MP3 named by its playlist position (01 - Title.mp3), so the folder
            sorts in playlist order. Tracks already in the folder are skipped.
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} title="Close" aria-label="Close">
          <X size={14} />
        </Button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <div>
          <label style={fieldLabel} htmlFor="playlist-download-url">
            Playlist link
          </label>
          <Input
            id="playlist-download-url"
            className="w-full"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setFormError(null);
            }}
            placeholder="https://music.youtube.com/playlist?list=…"
            disabled={active}
            spellCheck={false}
            autoComplete="off"
            autoFocus
          />
        </div>

        <div>
          <label style={fieldLabel} htmlFor="playlist-download-destination">
            Save to folder
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <Input
              id="playlist-download-destination"
              className="flex-1 min-w-0"
              value={destination}
              onChange={(e) => {
                setDestination(e.target.value);
                setDestinationTouched(true);
                setFormError(null);
              }}
              placeholder="D:\Music\My Setlist"
              disabled={active}
              spellCheck={false}
              autoComplete="off"
            />
            <Button type="button" onClick={browse} disabled={active}>
              <FolderOpen size={13} />
              Browse…
            </Button>
          </div>
        </div>
        <div
          data-testid="playlist-project-hint"
          style={{ fontSize: 11, color: 'var(--text-1)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          {project.audioDir ? (
            destination.trim() === project.audioDir ? (
              <span>This is the open project's audio folder, so the tracks are right there under Add Song.</span>
            ) : (
              <>
                <span>Not the open project's audio folder (for this download only).</span>
                <Button
                  type="button"
                  size="sm"
                  disabled={active}
                  onClick={() => {
                    setDestination(project.audioDir || '');
                    setDestinationTouched(false);
                  }}
                >
                  Use project folder
                </Button>
              </>
            )
          ) : (
            <>
              <span>No project folder yet, so tracks go wherever you choose. Save the project to keep its audio with it.</span>
              <Button type="button" size="sm" disabled={active} data-testid="playlist-save-project-first" onClick={() => void saveProjectFirst()}>
                Save project first
              </Button>
            </>
          )}
        </div>
        {/* Enter in either field starts the download. */}
        <button type="submit" hidden disabled={!canStart} />
      </form>

      {formError && (
        <div
          role="alert"
          data-testid="playlist-form-error"
          style={{
            display: 'flex',
            gap: 8,
            fontSize: 11.5,
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(244, 63, 94, 0.1)',
            border: '1px solid rgba(244, 63, 94, 0.4)',
            color: '#fecdd3',
            lineHeight: 1.4,
          }}
        >
          <XCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span style={{ overflowWrap: 'anywhere' }}>{formError}</span>
        </div>
      )}

      {state && active && <RunProgress state={state} />}
      {!active && checkResult && checkResult.ok && !formError && (
        <div style={panel} data-testid="playlist-check-summary">
          <div style={{ fontSize: 12, fontWeight: 700 }}>
            {checkResult.playlistTitle || 'Playlist'} · {checkResult.total ?? 0} tracks
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={checkResult.toDownload ? 'accent' : 'muted'}>
              {checkResult.toDownload ?? 0} to download
            </Badge>
            <Badge variant="success">
              {checkResult.alreadyPresent ?? 0} already in folder
            </Badge>
            {(checkResult.wouldRename?.length ?? 0) > 0 && (
              <Badge variant="warning">
                {checkResult.wouldRename!.length} different name
              </Badge>
            )}
          </div>
          {(checkResult.wouldRename?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11.5,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={renameExisting}
                  onChange={(e) => setRenameExisting(e.target.checked)}
                />
                <span>
                  Rename {checkResult.wouldRename!.length} existing{' '}
                  {checkResult.wouldRename!.length === 1 ? 'file' : 'files'} to match playlist order
                </span>
              </label>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  maxHeight: '18vh',
                  overflowY: 'auto',
                  fontSize: 11,
                  color: 'var(--text-1)',
                }}
              >
                {checkResult.wouldRename!.map((r) => (
                  <div key={r.index} style={{ overflowWrap: 'anywhere' }}>
                    <b>#{r.index}</b> {r.from} → {r.to}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {state && finished && !formError && !checkResult && (
        <RunSummary state={state} onUpdateTools={updateTools} updating={updating} />
      )}

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
        <div className="flex items-center gap-1.5">
          {state && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void api?.openPlaylistDestination?.()}
              title={state.destination}
            >
              <FolderOpen size={12} />
              Open folder
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={updateTools}
            disabled={active || updating}
            title={`Get the newest yt-dlp (fixes most YouTube download failures).\nTools are kept in: ${toolsDir}`}
          >
            <RefreshCw size={12} className={updating ? 'animate-spin' : undefined} />
            Update yt-dlp
          </Button>
        </div>
        <div className="flex gap-2">
          {active ? (
            <>
              <Button onClick={onClose} title="The download keeps running in the background">
                Hide
              </Button>
              <Button
                variant="destructive"
                onClick={() => void api?.cancelPlaylistDownload?.()}
                disabled={state?.phase === 'cancelling'}
              >
                {state?.phase === 'cancelling' ? 'Cancelling…' : 'Cancel download'}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose}>Close</Button>
              {api?.checkPlaylistDownload && (
                <Button
                  type="button"
                  onClick={() => void checkPlaylist()}
                  disabled={!canStart || checking}
                  title="Check which playlist songs are already in this folder before downloading"
                >
                  {checking ? <Loader2 size={13} className="animate-spin" /> : null}
                  {checking ? 'Checking…' : 'Check playlist'}
                </Button>
              )}
              <Button variant="primary" onClick={() => void start()} disabled={!canStart || checking}>
                <CloudDownload size={13} />
                {finished ? 'Download again' : 'Download'}
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Button + dialog. Self-contained so it can be dropped into any view;
 * while a download runs the button itself shows live progress.
 */
export default function PlaylistDownloadButton({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  const { state } = usePlaylistDownload();
  const [open, setOpen] = useState(false);
  const active = isPlaylistRunActive(state);

  const badge = useMemo(() => {
    if (!active || !state) return null;
    if (state.phase !== 'downloading' || !state.total) return 'Preparing…';
    const pending = state.tracks.filter((t) => t.status === 'pending' || t.status === 'downloading').length;
    return `${state.total - pending}/${state.total}`;
  }, [active, state]);

  if (!isPlaylistDownloadSupported()) return null;

  const close = () => {
    setOpen(false);
    if (active) {
      toast.info('The playlist download keeps running in the background. Its button in the Show Designer shows the progress.');
    }
  };

  return (
    <>
      <button
        type="button"
        className={cn('btn btn-sm', className)}
        style={style}
        onClick={() => setOpen(true)}
        title={
          active
            ? `Playlist download in progress — ${state?.message || ''}`
            : 'Download a YouTube Music playlist as MP3s (numbered in playlist order)'
        }
        data-testid="playlist-download-open"
      >
        {active ? <Loader2 size={12} className="animate-spin" /> : <CloudDownload size={12} />}
        <span>{badge ? `Downloading playlist · ${badge}` : 'Download Playlist…'}</span>
      </button>
      {open && createPortal(<PlaylistDownloadDialog onClose={close} />, document.body)}
    </>
  );
}
