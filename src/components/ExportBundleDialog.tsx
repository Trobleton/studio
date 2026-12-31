import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Coffee,
  FolderOpen,
  Loader2,
  Music,
  Package,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import {
  compileShow,
  estimateWavBytes,
  prepareShowForBundle,
  serializeManifest,
  WAV_SAMPLE_RATE,
  type Problem,
  type SongAudioFacts,
} from '../lib/showBundle';
import { decodeAudioToWav48k } from '../lib/showBundle/audioDecode';
import type { KohadaExportDataPayload, ShowData, ShowItem } from '../types/kohada';

export interface ExportBundleDialogProps {
  show: ShowData;
  /** Currently loaded Kohada .asset path in Studio, if any. */
  assetPath?: string | null;
  /** Open project folder path, if any (used to default destination to <project>/exports). */
  projectDir?: string | null;
  onClose: () => void;
}

type DialogPhase = 'checking' | 'ready' | 'exporting' | 'done' | 'cancelled' | 'failed';

type SongRunStatus = 'pending' | 'reading' | 'decoding' | 'writing' | 'done' | 'error';

interface SongProgressRow {
  itemId: string;
  title: string;
  durationSec: number;
  estimatedBytes: number;
  status: SongRunStatus;
  subProgress: number; // 0..1 while decoding
  writtenBytes?: number;
  error?: string;
}

function fmtDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return '0:00';
  const rounded = Math.round(totalSec);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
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
          transition: 'width 0.15s ease',
        }}
      />
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderRadius: 6,
  background: 'var(--bg-0)',
  border: '1px solid var(--border)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

function ProblemList({
  title,
  problems,
  severity,
}: {
  title: string;
  problems: Problem[];
  severity: 'error' | 'warning';
}) {
  if (!problems.length) return null;
  const color = severity === 'error' ? '#f43f5e' : '#f59e0b';
  const Icon = severity === 'error' ? XCircle : AlertTriangle;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color }}>
        <Icon size={13} />
        <span>
          {title} ({problems.length})
        </span>
      </div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          maxHeight: severity === 'error' ? '24vh' : '18vh',
          overflowY: 'auto',
        }}
        data-testid={`export-${severity}-list`}
      >
        {problems.map((p, idx) => (
          <div
            key={`${p.code}-${idx}`}
            style={{
              padding: '7px 10px',
              borderRadius: 5,
              background: 'var(--bg-0)',
              border: `1px solid ${color}44`,
              borderLeft: `3px solid ${color}`,
              fontSize: 11.5,
              lineHeight: 1.4,
              color: 'var(--text-0)',
              overflowWrap: 'anywhere',
            }}
          >
            {p.message}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ExportBundleDialog({
  show,
  assetPath,
  projectDir,
  onClose,
}: ExportBundleDialogProps) {
  const prepared = useMemo(() => prepareShowForBundle(show), [show]);
  const items = useMemo(
    () => (Array.isArray(prepared.show.items) ? (prepared.show.items as ShowItem[]) : []),
    [prepared.show.items]
  );
  const songs = useMemo(() => items.filter((it) => it.kind === 'song'), [items]);
  const breaks = useMemo(() => items.filter((it) => it.kind === 'break'), [items]);
  const totalSec = useMemo(
    () => items.reduce((sum, it) => sum + (Number(it.duration) > 0 ? Number(it.duration) : 0), 0),
    [items]
  );
  const estimatedBundleBytes = useMemo(() => {
    const wavTotal = songs.reduce((sum, s) => sum + estimateWavBytes(Number(s.duration) || 0), 0);
    // Rough manifest overhead (~256 KB headroom on top of WAVs).
    return wavTotal + 256 * 1024;
  }, [songs]);

  const [phase, setPhase] = useState<DialogPhase>('checking');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kohadaData, setKohadaData] = useState<KohadaExportDataPayload | null>(null);
  const [exporterInfo, setExporterInfo] = useState<{ name: string; version: string }>({
    name: 'Kohada Show Studio',
    version: '0.0.1',
  });
  const [problems, setProblems] = useState<Problem[]>([]);

  // Export run state
  const [songRows, setSongRows] = useState<SongProgressRow[]>([]);
  const [currentSongIndex, setCurrentSongIndex] = useState(0);
  const [stageMessage, setStageMessage] = useState('');
  const [destination, setDestination] = useState('');
  const [totalBytesWritten, setTotalBytesWritten] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeExportIdRef = useRef<string | null>(null);

  const errors = useMemo(() => problems.filter((p) => p.severity === 'error'), [problems]);
  const warnings = useMemo(() => problems.filter((p) => p.severity === 'warning'), [problems]);

  const runPreflight = useCallback(async () => {
    const api = window.kohadaAPI;
    if (!api?.getKohadaExportData || !api?.beginShowBundleExport) {
      setLoadError('Show bundle export requires restarting Kohada Show Studio after the latest build.');
      setPhase('ready');
      return;
    }

    setPhase('checking');
    setLoadError(null);
    setExportError(null);

    try {
      const assetRes = await api.getKohadaExportData(assetPath || undefined);
      if (!assetRes.ok) {
        setKohadaData(null);
        setProblems([]);
        setLoadError(assetRes.error || 'Could not read the Kohada show asset.');
        setPhase('ready');
        return;
      }

      setKohadaData(assetRes.data);
      setExporterInfo(assetRes.exporter);

      // Verify every song's source audio file exists on disk before running preflight compile.
      const preflightAudio: Record<string, SongAudioFacts> = {};
      await Promise.all(
        songs.map(async (song) => {
          const pathInBundle = `audio/${song.id}.wav`;
          if (!song.audioPath) {
            preflightAudio[song.id] = {
              path: pathInBundle,
              sampleRate: WAV_SAMPLE_RATE,
              sampleCount: null,
              channels: null,
              sha256: null,
              error: 'No audio file is linked to this song',
            };
            return;
          }
          const exists = await api.audioExists(song.audioPath);
          if (!exists) {
            preflightAudio[song.id] = {
              path: pathInBundle,
              sampleRate: WAV_SAMPLE_RATE,
              sampleCount: null,
              channels: null,
              sha256: null,
              error: `Audio file not found: ${song.audioPath}`,
            };
            return;
          }
          const approxSamples =
            typeof song.duration === 'number' && song.duration > 0
              ? Math.max(1, Math.round(song.duration * WAV_SAMPLE_RATE))
              : 1;
          preflightAudio[song.id] = {
            path: pathInBundle,
            sampleRate: WAV_SAMPLE_RATE,
            sampleCount: approxSamples,
            channels: 2,
            sha256: '0'.repeat(64),
          };
        })
      );

      const compiled = compileShow({
        show: prepared.show,
        kohada: {
          identity: assetRes.data.identity,
          pages: assetRes.data.pages,
          cues: assetRes.data.cues,
        },
        audio: preflightAudio,
        exporter: assetRes.exporter,
      });

      setProblems(compiled.problems);
      setPhase('ready');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
      setPhase('ready');
    }
  }, [assetPath, prepared.show, songs]);

  useEffect(() => {
    void runPreflight();
  }, [runPreflight]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase !== 'exporting') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, phase]);

  // Clean up any temp bundle if the component ever unmounts unexpectedly.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (activeExportIdRef.current) {
        void window.kohadaAPI?.abortShowBundleExport?.(activeExportIdRef.current);
        activeExportIdRef.current = null;
      }
    };
  }, []);

  const handleCancelExport = () => {
    if (phase !== 'exporting' || cancelling) return;
    setCancelling(true);
    setStageMessage('Cancelling export…');
    abortRef.current?.abort();
  };

  const handleStartExport = async () => {
    const api = window.kohadaAPI;
    if (
      !api?.beginShowBundleExport ||
      !api?.writeShowBundleWav ||
      !api?.finishShowBundleExport ||
      !api?.abortShowBundleExport ||
      !kohadaData ||
      errors.length > 0
    ) {
      return;
    }

    const beginRes = await api.beginShowBundleExport({
      showTitle: prepared.show.title || 'KohadaShow',
      projectDir: projectDir ?? (typeof show.projectDir === 'string' ? show.projectDir : null),
    });

    if (beginRes.status === 'canceled') return;
    if (beginRes.status === 'error') {
      setExportError(beginRes.error || 'Could not start export.');
      setPhase('failed');
      return;
    }

    const exportId = beginRes.exportId;
    activeExportIdRef.current = exportId;
    setDestination(beginRes.destination);
    setExportError(null);
    setCancelling(false);
    setTotalBytesWritten(0);
    setCurrentSongIndex(0);

    const initialRows: SongProgressRow[] = songs.map((s) => ({
      itemId: s.id,
      title: s.title || s.audioName || s.id,
      durationSec: Number(s.duration) || 0,
      estimatedBytes: estimateWavBytes(Number(s.duration) || 0),
      status: 'pending',
      subProgress: 0,
    }));
    setSongRows(initialRows);
    setPhase('exporting');

    const controller = new AbortController();
    abortRef.current = controller;

    const updateRow = (index: number, patch: Partial<SongProgressRow>) => {
      setSongRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    };

    const realAudioFacts: Record<string, SongAudioFacts> = {};
    let bytesWrittenSum = 0;

    try {
      for (let i = 0; i < songs.length; i++) {
        if (controller.signal.aborted) {
          throw new DOMException('Export cancelled', 'AbortError');
        }
        const song = songs[i];
        setCurrentSongIndex(i);
        setStageMessage(`Reading audio (${i + 1}/${songs.length}): ${song.title || song.id}`);
        updateRow(i, { status: 'reading', subProgress: 0 });

        let rawBuf: ArrayBuffer | null = await api.readAudioFile(song.audioPath || '');
        if (controller.signal.aborted) {
          rawBuf = null;
          throw new DOMException('Export cancelled', 'AbortError');
        }

        setStageMessage(`Converting to 48 kHz WAV (${i + 1}/${songs.length}): ${song.title || song.id}`);
        updateRow(i, { status: 'decoding', subProgress: 0 });

        let encoded = await decodeAudioToWav48k(rawBuf, {
          signal: controller.signal,
          onProgress: (fraction) => updateRow(i, { subProgress: fraction }),
        });
        // Release raw source audio buffer immediately after decoding.
        rawBuf = null;

        if (controller.signal.aborted) {
          throw new DOMException('Export cancelled', 'AbortError');
        }

        setStageMessage(`Writing WAV (${i + 1}/${songs.length}): ${song.title || song.id}`);
        updateRow(i, { status: 'writing', subProgress: 1 });

        const writeRes = await api.writeShowBundleWav({
          exportId,
          itemId: song.id,
          wavBytes: encoded.wavBytes,
        });

        realAudioFacts[song.id] = {
          path: `audio/${song.id}.wav`,
          sampleRate: encoded.sampleRate,
          sampleCount: encoded.sampleCount,
          channels: encoded.channels,
          sha256: encoded.sha256,
          dataByteLength: encoded.dataByteLength,
        };
        bytesWrittenSum += writeRes.bytesWritten;
        setTotalBytesWritten(bytesWrittenSum);
        updateRow(i, { status: 'done', subProgress: 1, writtenBytes: writeRes.bytesWritten });

        // Explicitly drop the WAV buffer reference and yield a frame so GC can reclaim memory between songs.
        encoded = null as never;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (controller.signal.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }

      setStageMessage('Compiling and validating show.json…');
      const finalCompile = compileShow({
        show: prepared.show,
        kohada: {
          identity: kohadaData.identity,
          pages: kohadaData.pages,
          cues: kohadaData.cues,
        },
        audio: realAudioFacts,
        exporter: exporterInfo,
      });

      setProblems(finalCompile.problems);

      if (!finalCompile.manifest) {
        await api.abortShowBundleExport(exportId);
        activeExportIdRef.current = null;
        setExportError(
          'Export stopped because validation found errors after decoding audio. Fix the errors listed below and try again.'
        );
        setPhase('failed');
        return;
      }

      setStageMessage('Writing show.json and finalizing bundle…');
      const showJson = serializeManifest(finalCompile.manifest);
      const finishRes = await api.finishShowBundleExport({ exportId, showJson });
      activeExportIdRef.current = null;

      if (!finishRes.ok) {
        setExportError(finishRes.error || 'Could not finalize the show bundle.');
        setPhase('failed');
        return;
      }

      setDestination(finishRes.destination);
      setPhase('done');
    } catch (err) {
      if (activeExportIdRef.current) {
        await api.abortShowBundleExport(activeExportIdRef.current).catch(() => {});
        activeExportIdRef.current = null;
      }
      const isAbort =
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError');
      if (isAbort) {
        setPhase('cancelled');
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        updateRow(currentSongIndex, { status: 'error', error: msg });
        setExportError(msg);
        setPhase('failed');
      }
    } finally {
      abortRef.current = null;
      setCancelling(false);
    }
  };

  const completedSongs = songRows.filter((r) => r.status === 'done').length;
  const activeRow = songRows[currentSongIndex];
  const overallPercent =
    songs.length > 0
      ? ((completedSongs + (activeRow && activeRow.status !== 'done' ? activeRow.subProgress * 0.8 : 0)) /
          songs.length) *
        100
      : 100;

  const canExport =
    phase === 'ready' && !loadError && Boolean(kohadaData) && errors.length === 0 && items.length > 0;

  const dialog = (
    <Dialog
      open
      onClose={phase === 'exporting' ? undefined : onClose}
      className="w-[640px]"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-bold">
            <Package size={17} color="var(--accent)" />
            Export Show Bundle
          </h3>
          <p className="mt-0.5 text-[11.5px] text-[var(--text-1)]">
            Compiles lighting cues into <code style={{ fontSize: 11 }}>show.json</code> and converts each song to 48 kHz 16-bit stereo WAV for Unity.
          </p>
        </div>
        {phase !== 'exporting' && (
          <Button variant="ghost" size="icon" onClick={onClose} title="Close" aria-label="Close">
            <X size={14} />
          </Button>
        )}
      </div>

      {/* Show Summary Bar */}
      <div style={panelStyle} data-testid="export-show-summary">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-0)' }}>
              {prepared.show.title || 'Untitled Show'}
            </div>
            {kohadaData && (
              <div style={{ fontSize: 11, color: 'var(--text-1)', marginTop: 2 }}>
                Kohada asset: <strong>{kohadaData.identity.assetName || kohadaData.sourcePath}</strong>
                {kohadaData.identity.version ? ` · Core ${kohadaData.identity.version}` : ''}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="accent">
              {songs.length} song{songs.length === 1 ? '' : 's'}
            </Badge>
            {breaks.length > 0 && (
              <Badge variant="muted">
                {breaks.length} break{breaks.length === 1 ? '' : 's'}
              </Badge>
            )}
            <Badge variant="muted">{fmtDuration(totalSec)}</Badge>
            <Badge variant="muted">~{fmtBytes(estimatedBundleBytes)}</Badge>
          </div>
        </div>
      </div>

      {/* Checking state */}
      {phase === 'checking' && (
        <div style={{ ...panelStyle, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Loader2 size={14} className="animate-spin" color="var(--accent)" />
          <span style={{ fontSize: 12 }}>Checking show cues, audio files, and Kohada asset…</span>
        </div>
      )}

      {/* Load error (e.g. missing .asset) */}
      {loadError && (
        <div
          role="alert"
          style={{
            ...panelStyle,
            borderColor: 'rgba(244, 63, 94, 0.45)',
            borderLeft: '3px solid #f43f5e',
            background: 'rgba(244, 63, 94, 0.08)',
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <XCircle size={15} color="#f43f5e" style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: 12, color: '#fecdd3', overflowWrap: 'anywhere' }}>{loadError}</div>
          </div>
        </div>
      )}

      {/* Ready state: validation summary + songs list */}
      {phase === 'ready' && !loadError && (
        <>
          {errors.length === 0 && warnings.length === 0 ? (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 6,
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#86efac',
                fontSize: 12,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <CheckCircle2 size={15} />
              <span>All checks passed — ready to export.</span>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <ProblemList title="Errors — fix before exporting" problems={errors} severity="error" />
              <ProblemList
                title="Warnings — review recommended (does not block export)"
                problems={warnings}
                severity="warning"
              />
            </div>
          )}

          {prepared.idChanges.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-1)' }}>
              {prepared.idChanges.length} item ID{prepared.idChanges.length === 1 ? ' was' : 's were'} safely
              normalized for bundle filenames (your saved show file is unchanged).
            </div>
          )}

          {/* Run order preview */}
          {items.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-1)' }}>
                Run order ({items.length} item{items.length === 1 ? '' : 's'})
              </div>
              <div
                style={{
                  ...panelStyle,
                  gap: 4,
                  maxHeight: '22vh',
                  overflowY: 'auto',
                  padding: '6px 8px',
                }}
              >
                {items.map((item, idx) => {
                  const isBreak = item.kind === 'break';
                  return (
                    <div
                      key={`${item.id || idx}-${idx}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '4px 6px',
                        borderRadius: 4,
                        fontSize: 11.5,
                        background: idx % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        {isBreak ? (
                          <Coffee size={12} color="#f59e0b" style={{ flexShrink: 0 }} />
                        ) : (
                          <Music size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                        )}
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: 'var(--text-0)',
                          }}
                        >
                          {item.title || (isBreak ? 'Break' : 'Untitled Song')}
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          flexShrink: 0,
                          fontSize: 11,
                          color: 'var(--text-1)',
                          fontFamily: 'monospace',
                        }}
                      >
                        <span>{isBreak && item.waitForGo ? `GO (${fmtDuration(item.duration)})` : fmtDuration(item.duration)}</span>
                        {!isBreak && <span style={{ width: 64, textAlign: 'right' }}>~{fmtBytes(estimateWavBytes(item.duration))}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Exporting progress state */}
      {phase === 'exporting' && (
        <div style={panelStyle} data-testid="export-progress">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700 }}>
            <Loader2 size={14} className="animate-spin" color="var(--accent)" />
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {stageMessage || 'Exporting show bundle…'}
            </span>
          </div>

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
                {completedSongs} of {songs.length} song{songs.length === 1 ? '' : 's'} written
              </span>
              <span>{fmtBytes(totalBytesWritten)} written</span>
            </div>
            <ProgressBar percent={overallPercent} color="#10b981" />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '26vh', overflowY: 'auto' }}>
            {songRows.map((row, idx) => (
              <div
                key={`${row.itemId}-${idx}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '4px 6px',
                  borderRadius: 4,
                  fontSize: 11.5,
                  background: idx === currentSongIndex ? 'rgba(56, 189, 248, 0.08)' : 'transparent',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  {row.status === 'done' ? (
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                  ) : row.status === 'error' ? (
                    <XCircle size={12} color="#f43f5e" style={{ flexShrink: 0 }} />
                  ) : row.status === 'pending' ? (
                    <Music size={12} color="var(--text-1)" style={{ flexShrink: 0, opacity: 0.5 }} />
                  ) : (
                    <Loader2 size={12} className="animate-spin" color="var(--accent)" style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {row.title}
                  </span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-1)', flexShrink: 0 }}>
                  {row.status === 'pending'
                    ? 'Waiting'
                    : row.status === 'reading'
                      ? 'Reading…'
                      : row.status === 'decoding'
                        ? `Converting ${Math.round(row.subProgress * 100)}%`
                        : row.status === 'writing'
                          ? 'Writing WAV…'
                          : row.status === 'done'
                            ? fmtBytes(row.writtenBytes || 0)
                            : 'Failed'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Cancelled state */}
      {phase === 'cancelled' && (
        <div style={{ ...panelStyle, borderLeft: '3px solid #f59e0b' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 700, color: '#fde68a' }}>
            <AlertTriangle size={15} color="#f59e0b" />
            <span>Export cancelled</span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>
            Temporary files were cleaned up and no existing show bundle was modified.
          </div>
        </div>
      )}

      {/* Failed state */}
      {phase === 'failed' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            role="alert"
            style={{
              ...panelStyle,
              borderColor: 'rgba(244, 63, 94, 0.45)',
              borderLeft: '3px solid #f43f5e',
              background: 'rgba(244, 63, 94, 0.08)',
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <XCircle size={15} color="#f43f5e" style={{ flexShrink: 0, marginTop: 1 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fecdd3' }}>Export failed</div>
                <div style={{ fontSize: 11.5, color: '#fecdd3', marginTop: 2, overflowWrap: 'anywhere' }}>
                  {exportError || 'An unexpected error occurred. No partial bundle was written.'}
                </div>
              </div>
            </div>
          </div>
          <ProblemList title="Validation errors" problems={errors} severity="error" />
        </div>
      )}

      {/* Done state */}
      {phase === 'done' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="export-complete">
          <div style={{ ...panelStyle, borderLeft: '3px solid #10b981' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 700, color: '#86efac' }}>
              <CheckCircle2 size={16} color="#10b981" />
              <span>Show bundle exported</span>
            </div>
            <div
              style={{
                fontFamily: 'Cascadia Mono, Consolas, monospace',
                fontSize: 11.5,
                padding: '6px 8px',
                borderRadius: 4,
                background: 'var(--bg-1)',
                border: '1px solid var(--border)',
                color: 'var(--text-0)',
                overflowWrap: 'anywhere',
                userSelect: 'text',
              }}
            >
              {destination}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-0)', lineHeight: 1.45 }}>
              Next step: in Unity, open{' '}
              <strong>Tools &gt; Troble Hall &gt; Show &gt; Import Show Bundle...</strong> and pick this folder.
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="success">{songs.length} WAV{songs.length === 1 ? '' : 's'} written</Badge>
              <Badge variant="muted">{fmtBytes(totalBytesWritten)} audio</Badge>
              {warnings.length > 0 && (
                <Badge variant="warning">
                  {warnings.length} warning{warnings.length === 1 ? '' : 's'}
                </Badge>
              )}
            </div>
          </div>
          <ProblemList title="Warnings from final compile" problems={warnings} severity="warning" />
        </div>
      )}

      {/* Footer buttons */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
        <div className="flex items-center gap-1.5">
          {phase === 'done' && (
            <Button
              variant="default"
              size="sm"
              onClick={() => void window.kohadaAPI?.openLastShowBundle?.()}
              data-testid="export-open-folder"
            >
              <FolderOpen size={13} />
              Open folder
            </Button>
          )}
          {(phase === 'ready' || phase === 'failed') && (
            <Button variant="ghost" size="sm" onClick={() => void runPreflight()}>
              <RefreshCw size={12} />
              Re-check
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          {phase === 'exporting' ? (
            <Button variant="destructive" onClick={handleCancelExport} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : 'Cancel export'}
            </Button>
          ) : phase === 'done' ? (
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              <Button onClick={onClose}>Close</Button>
              <Button
                variant="primary"
                onClick={() => void handleStartExport()}
                disabled={!canExport}
                data-testid="export-start-btn"
              >
                <Package size={13} />
                Export Show…
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );

  return createPortal(dialog, document.body);
}
