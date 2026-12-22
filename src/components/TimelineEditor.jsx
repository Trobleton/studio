import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import {
  Play,
  Pause,
  Square,
  SkipBack,
  Scissors,
  Wand2,
  Trash2,
  Volume2,
  VolumeX,
  Music,
  Plus,
  ZoomIn,
  ZoomOut,
  Zap,
  FileText,
  X,
  Copy,
  ClipboardPaste,
  Magnet,
  Edit2,
} from 'lucide-react';
import { SECTION_TYPES, getSectionColor } from '../lib/audioAnalyzer';
import { parseExternalSections } from '../lib/sectionImporter';
import { midiEngine } from '../lib/kohadaMidi';
import CueDiagram from './CueDiagram';

export const DEFAULT_TRACKS = [
  { id: 'cues', title: 'Main Cues', sub: '32-tile looks', accent: '#38bdf8' },
  { id: 'hits', title: 'HITs & Accents', sub: 'Holdable / Strobe', accent: '#06b6d4' },
  { id: 'colors', title: 'Color Override', sub: '11 chips + OFF', accent: '#ec4899' },
  { id: 'fx', title: 'FX & Master', sub: 'Fade / Speed / GM', accent: '#10b981' },
];

const TRACK_COLORS = ['#38bdf8', '#06b6d4', '#ec4899', '#10b981', '#f59e0b', '#a855f7', '#f43f5e', '#818cf8'];

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenth = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${tenth}`;
}

export default function TimelineEditor({
  show,
  kohadaShow,
  peaks,
  isPlaying,
  currentTime,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  liveStageState,
  cueTransitions,
  hoverPreview,
  onPlayPause,
  onStop,
  onSeek,
  onImportAudio,
  onUpdateShow,
  onAutoFillCues,
  selectedEventId,
  onSelectEvent,
  onToast,
}) {
  const [pxPerSec, setPxPerSec] = useState(28);
  const [snapMode, setSnapMode] = useState('beat'); // free | half | beat | bar
  const [selectedSectionId, setSelectedSectionId] = useState(null);
  const [dragOverLane, setDragOverLane] = useState(null);
  const [dragOverSectionId, setDragOverSectionId] = useState(null);
  const [showSectionModal, setShowSectionModal] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [sectionError, setSectionError] = useState('');
  const [clipboardEvent, setClipboardEvent] = useState(null);
  const [editingTrackId, setEditingTrackId] = useState(null);
  const [editingTrackName, setEditingTrackName] = useState('');

  const scrollRef = useRef(null);
  const waveCanvasRef = useRef(null);
  const laneRefs = useRef({});
  const showRef = useRef(show);
  const currentTimeRef = useRef(currentTime);

  useEffect(() => {
    showRef.current = show;
  }, [show]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const tracks = useMemo(
    () => (show.tracks && show.tracks.length > 0 ? show.tracks : DEFAULT_TRACKS),
    [show.tracks]
  );

  const duration = Math.max(show.duration || 0, 10);
  const totalWidth = Math.max(900, Math.ceil(duration * pxPerSec) + 80);

  const snapTime = useCallback(
    (t, allowPlayheadMagnet = true) => {
      const clamped = Math.max(0, Math.min(duration, t));
      // Magnetic snap to timeline cursor (playhead) when within ~10px
      if (allowPlayheadMagnet && Math.abs(clamped - currentTimeRef.current) * pxPerSec <= 10) {
        return Number(currentTimeRef.current.toFixed(3));
      }
      if (snapMode === 'free' || !show.bpm) return Number(clamped.toFixed(2));
      const beatSec = 60 / show.bpm;
      const unit =
        snapMode === 'half' ? beatSec * 0.5 : snapMode === 'bar' ? beatSec * 4 : beatSec;
      return Number((Math.round(clamped / unit) * unit).toFixed(3));
    },
    [duration, snapMode, show.bpm, pxPerSec]
  );

  // Copy / Paste / Snap actions
  const copySelectedEvent = useCallback(() => {
    const ev = (showRef.current.events || []).find((e) => e.id === selectedEventId);
    if (!ev) return;
    setClipboardEvent({ ...ev });
    onToast?.(`Copied "${ev.label}" (press Ctrl+V to paste at playhead)`);
  }, [selectedEventId, onToast]);

  const pasteClipboardEvent = useCallback(() => {
    if (!clipboardEvent) return;
    const pasteTime = Number(currentTimeRef.current.toFixed(3));
    const newEvt = {
      ...clipboardEvent,
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: pasteTime,
    };
    onUpdateShow({
      ...showRef.current,
      events: [...(showRef.current.events || []), newEvt].sort((a, b) => a.time - b.time),
    });
    onSelectEvent(newEvt.id);
    onToast?.(`Pasted "${newEvt.label}" at ${formatTime(pasteTime)}`);
  }, [clipboardEvent, onUpdateShow, onSelectEvent, onToast]);

  const snapSelectedToPlayhead = useCallback(() => {
    if (!selectedEventId) return;
    const targetTime = Number(currentTimeRef.current.toFixed(3));
    onUpdateShow({
      ...showRef.current,
      events: (showRef.current.events || [])
        .map((ev) => (ev.id === selectedEventId ? { ...ev, time: targetTime } : ev))
        .sort((a, b) => a.time - b.time),
    });
    onToast?.(`Snapped event to playhead (${formatTime(targetTime)})`);
  }, [selectedEventId, onUpdateShow, onToast]);

  // Draw waveform + beat grid + section tints on canvas
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const height = 112;
    canvas.width = totalWidth * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${totalWidth}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, totalWidth, height);

    for (const sec of show.sections || []) {
      const x0 = sec.start * pxPerSec;
      const w = Math.max(1, (sec.end - sec.start) * pxPerSec);
      ctx.fillStyle = `${sec.color || '#38bdf8'}16`;
      ctx.fillRect(x0, 0, w, height);
      ctx.strokeStyle = `${sec.color || '#38bdf8'}55`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 0.5, 0);
      ctx.lineTo(x0 + 0.5, height);
      ctx.stroke();
    }

    if (show.bpm > 0) {
      const beatSec = 60 / show.bpm;
      const totalBeats = Math.ceil(duration / beatSec);
      for (let b = 0; b <= totalBeats; b++) {
        const x = b * beatSec * pxPerSec;
        const isBar = b % 4 === 0;
        if (!isBar && pxPerSec < 16) continue;
        ctx.strokeStyle = isBar ? 'rgba(148, 163, 184, 0.18)' : 'rgba(148, 163, 184, 0.06)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();
      }
    }

    const midY = height / 2;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.moveTo(0, midY + 0.5);
    ctx.lineTo(totalWidth, midY + 0.5);
    ctx.stroke();

    if (peaks && peaks.length > 0 && show.duration > 0) {
      const audioWidth = show.duration * pxPerSec;
      const barStep = 2;
      const grad = ctx.createLinearGradient(0, 8, 0, height - 8);
      grad.addColorStop(0, '#38bdf8');
      grad.addColorStop(0.5, '#818cf8');
      grad.addColorStop(1, '#38bdf8');
      ctx.fillStyle = grad;

      for (let x = 0; x < audioWidth; x += barStep) {
        const idx = Math.min(peaks.length - 1, Math.floor((x / audioWidth) * peaks.length));
        const amp = peaks[idx] || 0;
        const barH = Math.max(2, amp * (height - 16));
        ctx.fillRect(x, midY - barH / 2, 1.5, barH);
      }
    }
  }, [peaks, totalWidth, pxPerSec, duration, show.duration, show.bpm, show.sections]);

  // Auto-follow playhead while playing
  useEffect(() => {
    if (!isPlaying || !scrollRef.current) return;
    const el = scrollRef.current;
    const playX = currentTime * pxPerSec;
    if (playX > el.scrollLeft + el.clientWidth - 90 || playX < el.scrollLeft) {
      el.scrollLeft = Math.max(0, playX - 120);
    }
  }, [isPlaying, currentTime, pxPerSec]);

  // Keyboard shortcuts: Delete, Space, Ctrl+C, Ctrl+V, Ctrl+D, S (Snap to Playhead)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedEventId) {
        e.preventDefault();
        copySelectedEvent();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardEvent) {
        e.preventDefault();
        pasteClipboardEvent();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedEventId) {
        e.preventDefault();
        const ev = (showRef.current.events || []).find((x) => x.id === selectedEventId);
        if (ev) {
          const dup = {
            ...ev,
            id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            time: Math.min(duration, Number((ev.time + 1).toFixed(2))),
          };
          onUpdateShow({
            ...showRef.current,
            events: [...(showRef.current.events || []), dup].sort((a, b) => a.time - b.time),
          });
          onSelectEvent(dup.id);
        }
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 's' && selectedEventId) {
        e.preventDefault();
        snapSelectedToPlayhead();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEventId) {
        e.preventDefault();
        onUpdateShow({
          ...showRef.current,
          events: (showRef.current.events || []).filter((ev) => ev.id !== selectedEventId),
        });
        onSelectEvent(null);
      } else if (e.key === ' ') {
        e.preventDefault();
        onPlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedEventId,
    clipboardEvent,
    duration,
    copySelectedEvent,
    pasteClipboardEvent,
    snapSelectedToPlayhead,
    onUpdateShow,
    onSelectEvent,
    onPlayPause,
  ]);

  const handleTimelineClickSeek = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    onSeek(Math.max(0, Math.min(duration, x / pxPerSec)));
  };

  // Drag & Drop from Palette onto ANY Track Lane (places directly on that track!)
  const handleLaneDrop = (e, laneId) => {
    e.preventDefault();
    setDragOverLane(null);
    const raw = e.dataTransfer.getData('application/x-kohada-event');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const t = snapTime(x / pxPerSec);
      const newEvt = {
        ...payload,
        id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lane: laneId, // Respect the exact track the user dropped onto!
        time: t,
      };
      onUpdateShow({
        ...show,
        tracks,
        events: [...show.events, newEvt].sort((a, b) => a.time - b.time),
      });
      onSelectEvent(newEvt.id);
      setSelectedSectionId(null);
    } catch (err) {
      console.error('Drop parse failed', err);
    }
  };

  // Drag & Drop from Palette directly onto a Section header -> snaps to section start!
  const handleSectionDrop = (e, sec) => {
    e.preventDefault();
    setDragOverSectionId(null);
    const raw = e.dataTransfer.getData('application/x-kohada-event');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const targetLane = tracks.some((tr) => tr.id === payload.lane) ? payload.lane : tracks[0].id;
      const newEvt = {
        ...payload,
        id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lane: targetLane,
        time: Number((sec.start || 0).toFixed(3)),
      };
      onUpdateShow({
        ...show,
        tracks,
        events: [...show.events, newEvt].sort((a, b) => a.time - b.time),
      });
      onSelectEvent(newEvt.id);
      setSelectedSectionId(null);
    } catch (err) {
      console.error('Section drop parse failed', err);
    }
  };

  // Move existing event horizontally (with playhead magnet) AND vertically across tracks!
  const startMoveEvent = (e, evt) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectEvent(evt.id);
    setSelectedSectionId(null);

    const startX = e.clientX;
    const origTime = evt.time;

    const onMove = (me) => {
      const dx = me.clientX - startX;
      const nextTime = snapTime(origTime + dx / pxPerSec, true);

      // Detect if cursor moved over another track vertically
      let targetLane = evt.lane;
      for (const tr of tracks) {
        const el = laneRefs.current[tr.id];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (me.clientY >= r.top && me.clientY <= r.bottom) {
          targetLane = tr.id;
          break;
        }
      }

      onUpdateShow({
        ...showRef.current,
        events: (showRef.current.events || []).map((item) =>
          item.id === evt.id ? { ...item, time: nextTime, lane: targetLane } : item
        ),
      });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Resize event duration (for holdable HITs / STROBE)
  const startResizeEvent = (e, evt) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = evt.duration || 1.0;

    const onMove = (me) => {
      const dx = me.clientX - startX;
      const nextDur = Math.max(0.2, Number((origDur + dx / pxPerSec).toFixed(2)));
      onUpdateShow({
        ...showRef.current,
        events: (showRef.current.events || []).map((item) =>
          item.id === evt.id ? { ...item, duration: nextDur } : item
        ),
      });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Custom track management
  const addNewTrack = () => {
    const idx = tracks.length;
    const newTrack = {
      id: `track_${Date.now()}`,
      title: `Track ${idx + 1}`,
      sub: 'Custom lane',
      accent: TRACK_COLORS[idx % TRACK_COLORS.length],
    };
    onUpdateShow({ ...show, tracks: [...tracks, newTrack] });
    setEditingTrackId(newTrack.id);
    setEditingTrackName(newTrack.title);
  };

  const commitRenameTrack = (trackId) => {
    const clean = editingTrackName.trim();
    if (clean) {
      onUpdateShow({
        ...show,
        tracks: tracks.map((t) => (t.id === trackId ? { ...t, title: clean } : t)),
      });
    }
    setEditingTrackId(null);
  };

  const deleteTrack = (trackId) => {
    if (tracks.length <= 1) return;
    const remaining = tracks.filter((t) => t.id !== trackId);
    const fallbackLane = remaining[0].id;
    onUpdateShow({
      ...show,
      tracks: remaining,
      events: (show.events || []).map((ev) => (ev.lane === trackId ? { ...ev, lane: fallbackLane } : ev)),
    });
  };

  // Resize boundary between section[idx] and section[idx+1]
  const startResizeSection = (e, idx) => {
    e.stopPropagation();
    const sections = show.sections || [];
    if (idx >= sections.length - 1) return;
    const startX = e.clientX;
    const origBoundary = sections[idx].end;
    const minT = sections[idx].start + 2;
    const maxT = sections[idx + 1].end - 2;

    const onMove = (me) => {
      const dx = me.clientX - startX;
      const nextT = Math.max(minT, Math.min(maxT, snapTime(origBoundary + dx / pxPerSec)));
      const updated = sections.map((s, i) => {
        if (i === idx) return { ...s, end: nextT };
        if (i === idx + 1) return { ...s, start: nextT };
        return s;
      });
      onUpdateShow({ ...showRef.current, sections: updated });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const splitSectionAtPlayhead = () => {
    const t = snapTime(currentTime, false);
    const sections = show.sections || [];
    const idx = sections.findIndex((s) => t > s.start + 1 && t < s.end - 1);
    if (idx === -1) return;
    const target = sections[idx];
    const left = { ...target, end: t };
    const right = {
      id: `sec_${Date.now()}`,
      name: 'New Section',
      start: t,
      end: target.end,
      color: '#818cf8',
    };
    const next = [...sections.slice(0, idx), left, right, ...sections.slice(idx + 1)];
    onUpdateShow({ ...show, sections: next });
    setSelectedSectionId(right.id);
    onSelectEvent(null);
  };

  const deleteSection = (secId) => {
    const sections = show.sections || [];
    if (sections.length <= 1) return;
    const idx = sections.findIndex((s) => s.id === secId);
    if (idx === -1) return;
    const next = [...sections];
    if (idx === 0) {
      next[1] = { ...next[1], start: 0 };
    } else {
      next[idx - 1] = { ...next[idx - 1], end: next[idx].end };
    }
    next.splice(idx, 1);
    onUpdateShow({ ...show, sections: next });
    setSelectedSectionId(null);
  };

  const handleApplyPastedSections = () => {
    try {
      setSectionError('');
      const { bpm, sections } = parseExternalSections(pasteText, show.duration || 0);
      onUpdateShow({
        ...show,
        ...(bpm ? { bpm } : {}),
        sections,
      });
      setShowSectionModal(false);
      setPasteText('');
    } catch (err) {
      setSectionError(err.message);
    }
  };

  const handleBrowseSectionsFile = async () => {
    try {
      setSectionError('');
      const picked = await window.kohadaAPI.openSectionsDialog();
      if (!picked) return;
      const { bpm, sections } = parseExternalSections(picked.content, show.duration || 0);
      onUpdateShow({
        ...show,
        ...(bpm ? { bpm } : {}),
        sections,
      });
      setShowSectionModal(false);
      setPasteText('');
    } catch (err) {
      setSectionError(err.message);
    }
  };

  const selectedEvent = (show.events || []).find((e) => e.id === selectedEventId) || null;
  const selectedSection = (show.sections || []).find((s) => s.id === selectedSectionId) || null;

  const lookupEventSprite = (ev) => {
    if (!kohadaShow?.pages) return null;
    const p = kohadaShow.pages[ev.page ?? 0];
    if (!p) return null;
    if (ev.type === 'cue') return p.cues?.[ev.slot ?? 0]?.sprite || null;
    if (ev.type === 'hit') return p.hits?.[ev.hitIndex ?? 0]?.sprite || null;
    return null;
  };

  const previewTarget = hoverPreview
    ? {
        mode: 'PALETTE PREVIEW',
        label: hoverPreview.label,
        sub: `${hoverPreview.category} · P${(hoverPreview.page ?? 0) + 1}`,
        sprite: hoverPreview.sprite,
        colorTint: null,
        masterPct: 100,
        blackout: false,
        whiteHouse: false,
        strobe: false,
      }
    : {
        mode: isPlaying ? 'LIVE STAGE' : 'STAGE AT PLAYHEAD',
        label: liveStageState?.activeHit?.label || liveStageState?.activeCue?.label || 'Stage Idle',
        sub: liveStageState?.activeHit
          ? 'HOLDING HIT PAD'
          : liveStageState?.activeCue
          ? `P${(liveStageState.activeCue.page ?? 0) + 1} · Cue #${(liveStageState.activeCue.slot ?? 0) + 1}`
          : 'Drop a cue onto any track',
        sprite: liveStageState?.activeSprite || null,
        colorTint: liveStageState?.colorTint || null,
        masterPct: liveStageState?.masterPct ?? 100,
        blackout: !!liveStageState?.blackout,
        whiteHouse: !!liveStageState?.whiteHouse,
        strobe: !!liveStageState?.strobe,
      };

  if (!show.audioPath) {
    return (
      <div className="editor-main">
        <div className="empty-stage">
          <div className="empty-card">
            <div
              style={{
                width: 54,
                height: 54,
                borderRadius: 14,
                background: 'linear-gradient(135deg, rgba(56,189,248,0.2), rgba(129,140,248,0.25))',
                border: '1px solid rgba(56,189,248,0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#38bdf8',
              }}
            >
              <Music size={28} />
            </div>
            <h2 style={{ fontSize: 18, fontWeight: 700 }}>Import a Song to Build Your Kohada Show</h2>
            <p style={{ color: '#94a3b8', lineHeight: 1.5, fontSize: 13 }}>
              Drop in any <strong>MP3, WAV, OGG, or FLAC</strong> track. Kohada Show Studio will
              automatically detect the BPM and break the song into editable sections (or let you
              import external sections) so you can drag and drop your Kohada LX lights straight onto
              the timeline.
            </p>
            <button className="btn btn-primary" style={{ padding: '10px 18px', fontSize: 13 }} onClick={onImportAudio}>
              <Plus size={15} />
              Import Song Audio
            </button>
          </div>
        </div>
      </div>
    );
  }

  const tickStepSec = pxPerSec >= 40 ? 2 : pxPerSec >= 18 ? 5 : 10;
  const ticks = [];
  for (let t = 0; t <= duration; t += tickStepSec) {
    ticks.push(t);
  }

  // Fallback mapping for events whose lane id isn't in tracks
  const trackIds = new Set(tracks.map((t) => t.id));

  return (
    <div className="editor-main">
      {/* Transport & Controls Bar */}
      <div className="transport-bar">
        <div className="transport-group">
          <button className="btn btn-icon" onClick={() => onSeek(0)} title="Rewind to Start">
            <SkipBack size={14} />
          </button>
          <button
            className={`btn ${isPlaying ? 'btn-danger' : 'btn-primary'}`}
            style={{ minWidth: 78, justifyContent: 'center' }}
            onClick={onPlayPause}
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button className="btn btn-icon" onClick={onStop} title="Stop & Release Holds">
            <Square size={13} />
          </button>

          <div className="time-readout">
            {formatTime(currentTime)} <span style={{ color: '#64748b' }}>/ {formatTime(duration)}</span>
          </div>

          {/* Audio Volume Control */}
          <div className="volume-pill" title="Playback Volume">
            <button
              className="btn btn-icon"
              style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
              onClick={onToggleMute}
              title={muted ? 'Unmute Audio' : 'Mute Audio'}
            >
              {muted || volume === 0 ? <VolumeX size={14} color="#f43f5e" /> : <Volume2 size={14} color="#38bdf8" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              style={{ width: 64, accentColor: '#38bdf8' }}
            />
          </div>

          <input
            className="input"
            style={{ width: 145, fontWeight: 600 }}
            value={show.title || ''}
            onChange={(e) => onUpdateShow({ ...show, title: e.target.value })}
            placeholder="Show Title"
            title="Show Title"
          />
        </div>

        <div className="transport-group">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 700 }}>BPM</span>
            <input
              type="number"
              className="input"
              style={{ width: 52, textAlign: 'center', fontWeight: 700 }}
              value={show.bpm || 128}
              min={40}
              max={240}
              onChange={(e) => onUpdateShow({ ...show, bpm: Math.max(40, Math.min(240, Number(e.target.value) || 128)) })}
            />
          </div>

          <select
            className="select"
            value={snapMode}
            onChange={(e) => setSnapMode(e.target.value)}
            title="Grid Snap"
          >
            <option value="beat">Snap: 1 Beat</option>
            <option value="half">Snap: 1/2 Beat</option>
            <option value="bar">Snap: 1 Bar</option>
            <option value="free">Snap: Free</option>
          </select>

          <button className="btn btn-sm" onClick={splitSectionAtPlayhead} title="Split section at playhead">
            <Scissors size={13} />
            Split
          </button>

          <button
            className="btn btn-sm"
            onClick={() => {
              setSectionError('');
              setShowSectionModal(true);
            }}
            title="Import external sections (.json, Audacity .txt, .csv) or paste timestamps"
            style={{ borderColor: 'rgba(56,189,248,0.45)', color: '#7dd3fc' }}
          >
            <FileText size={13} />
            Sections
          </button>

          <button
            className="btn btn-sm"
            onClick={onAutoFillCues}
            title="Auto-plan Kohada LX cues across every section"
            style={{ borderColor: 'rgba(168,85,247,0.45)', color: '#d8b4fe' }}
          >
            <Wand2 size={13} />
            Auto
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <ZoomOut size={13} color="#64748b" />
            <input
              type="range"
              min={10}
              max={90}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
              style={{ width: 58, accentColor: '#38bdf8' }}
              title="Timeline Zoom"
            />
            <ZoomIn size={13} color="#64748b" />
          </div>
        </div>
      </div>

      {/* Live Stage Light Preview Strip */}
      <div className="stage-preview-strip">
        <div className="stage-preview-box">
          <div className="stage-preview-frame" style={{ position: 'relative' }}>
            {!hoverPreview && liveStageState?.isTransitioning && liveStageState?.prevSprite && (
              <div style={{ position: 'absolute', inset: 3, zIndex: 1 }}>
                <CueDiagram
                  sprite={liveStageState.prevSprite}
                  width={184}
                  height={100}
                  colorTint={previewTarget.colorTint}
                  masterPct={previewTarget.masterPct}
                  blackout={previewTarget.blackout}
                  whiteHouse={previewTarget.whiteHouse}
                />
              </div>
            )}
            <div
              style={{
                position: 'relative',
                zIndex: 2,
                opacity:
                  !hoverPreview && liveStageState?.isTransitioning && liveStageState?.prevSprite
                    ? liveStageState.transitionProgress
                    : 1,
              }}
            >
              <CueDiagram
                sprite={previewTarget.sprite}
                width={184}
                height={100}
                colorTint={previewTarget.colorTint}
                masterPct={previewTarget.masterPct}
                blackout={previewTarget.blackout}
                whiteHouse={previewTarget.whiteHouse}
                strobe={previewTarget.strobe}
              />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 210 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: 0.9,
                color: hoverPreview
                  ? '#f59e0b'
                  : liveStageState?.isTransitioning
                  ? '#fbbf24'
                  : '#38bdf8',
              }}
            >
              {!hoverPreview && liveStageState?.isTransitioning
                ? `TRANSITIONING (${Math.round(liveStageState.transitionProgress * 100)}% · ${liveStageState.transitionRemainingSec.toFixed(1)}s left)`
                : previewTarget.mode}
            </span>
            <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>{previewTarget.label}</div>
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{previewTarget.sub}</div>
            {!hoverPreview && liveStageState?.isTransitioning && (
              <div className="transition-progress-track">
                <div
                  className="transition-progress-fill"
                  style={{ width: `${Math.round(liveStageState.transitionProgress * 100)}%` }}
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: 10.5,
                  padding: '2px 7px',
                  borderRadius: 4,
                  background: '#181d29',
                  border: '1px solid #273043',
                  color: '#cbd5e1',
                }}
              >
                Master: {previewTarget.masterPct}%
              </span>
              {previewTarget.colorTint && (
                <span
                  style={{
                    fontSize: 10.5,
                    padding: '2px 7px',
                    borderRadius: 4,
                    background: `${previewTarget.colorTint}28`,
                    border: `1px solid ${previewTarget.colorTint}`,
                    color: '#fff',
                  }}
                >
                  Color Override
                </span>
              )}
              {previewTarget.strobe && (
                <span
                  style={{
                    fontSize: 10.5,
                    padding: '2px 7px',
                    borderRadius: 4,
                    background: 'rgba(56,189,248,0.2)',
                    border: '1px solid #38bdf8',
                    color: '#7dd3fc',
                  }}
                >
                  STROBE
                </span>
              )}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {clipboardEvent && (
            <button
              className="btn btn-sm"
              onClick={pasteClipboardEvent}
              style={{ borderColor: 'rgba(16,185,129,0.5)', color: '#6ee7b7' }}
              title="Paste copied item at current playhead (Ctrl+V)"
            >
              <ClipboardPaste size={13} />
              Paste "{clipboardEvent.label}"
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={addNewTrack}
            title="Add a new custom lighting track"
          >
            <Plus size={13} />
            New Track
          </button>
        </div>
      </div>

      {/* Scrollable Multi-Track Timeline (supports vertical scrolling as you add tracks) */}
      <div className="timeline-outer-scroll">
        <div className="timeline-container">
          {/* Left Track Headers */}
          <div className="track-headers">
            <div className="th-ruler">TIME / BEATS</div>
            <div className="th-sections">SECTIONS</div>
            <div className="th-wave">
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#e2e8f0', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Volume2 size={13} color="#38bdf8" />
                Audio Track
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: '#64748b',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={show.audioName}
              >
                {show.audioName}
              </div>
            </div>
            {tracks.map((lane) => (
              <div
                key={lane.id}
                className="th-lane"
                style={{ borderLeft: `3px solid ${lane.accent || '#38bdf8'}` }}
              >
                {editingTrackId === lane.id ? (
                  <input
                    className="input"
                    style={{ width: '100%', padding: '2px 5px', fontSize: 11.5, fontWeight: 700 }}
                    autoFocus
                    value={editingTrackName}
                    onChange={(e) => setEditingTrackName(e.target.value)}
                    onBlur={() => commitRenameTrack(lane.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRenameTrack(lane.id);
                      if (e.key === 'Escape') setEditingTrackId(null);
                    }}
                  />
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: '#f1f5f9',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        cursor: 'text',
                      }}
                      onDoubleClick={() => {
                        setEditingTrackId(lane.id);
                        setEditingTrackName(lane.title);
                      }}
                      title="Double-click to rename track"
                    >
                      {lane.title}
                    </div>
                    <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                      <button
                        className="track-mini-btn"
                        onClick={() => {
                          setEditingTrackId(lane.id);
                          setEditingTrackName(lane.title);
                        }}
                        title="Rename track"
                      >
                        <Edit2 size={11} />
                      </button>
                      {tracks.length > 1 && (
                        <button
                          className="track-mini-btn danger"
                          onClick={() => deleteTrack(lane.id)}
                          title="Delete track (moves items to Track 1)"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div style={{ fontSize: 9.5, color: '#64748b' }}>
                  {(show.events || []).filter((e) => (trackIds.has(e.lane) ? e.lane : tracks[0].id) === lane.id).length} items
                </div>
              </div>
            ))}
            <div style={{ padding: 8 }}>
              <button
                className="btn btn-sm"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={addNewTrack}
              >
                <Plus size={12} />
                Add Track
              </button>
            </div>
          </div>

          {/* Horizontal Scrollable Timeline Content */}
          <div className="timeline-scroll" ref={scrollRef}>
            <div className="timeline-canvas-wrap" style={{ width: totalWidth }}>
              {/* Time Ruler */}
              <div className="ruler-row" onClick={handleTimelineClickSeek}>
                {ticks.map((t) => (
                  <div
                    key={t}
                    style={{
                      position: 'absolute',
                      left: t * pxPerSec,
                      top: 0,
                      bottom: 0,
                      borderLeft: '1px solid #273043',
                      paddingLeft: 4,
                      fontSize: 10,
                      color: '#64748b',
                      lineHeight: '22px',
                      pointerEvents: 'none',
                    }}
                  >
                    {formatTime(t).replace(/\.\d$/, '')}
                  </div>
                ))}
              </div>

              {/* Song Sections Strip */}
              <div className="sections-row">
                {(show.sections || []).map((sec, idx) => {
                  const left = sec.start * pxPerSec;
                  const width = Math.max(24, (sec.end - sec.start) * pxPerSec);
                  const isSel = selectedSectionId === sec.id;
                  const isOver = dragOverSectionId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      className={`section-block ${isSel ? 'selected' : ''} ${isOver ? 'drag-over' : ''}`}
                      style={{
                        left: left + 1,
                        width: width - 2,
                        background: `${sec.color || '#38bdf8'}30`,
                        borderColor: `${sec.color || '#38bdf8'}88`,
                        color: '#f8fafc',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSectionId(sec.id);
                        onSelectEvent(null);
                        onSeek(sec.start);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverSectionId(sec.id);
                      }}
                      onDragLeave={() => setDragOverSectionId(null)}
                      onDrop={(e) => handleSectionDrop(e, sec)}
                      title={`${sec.name} (${formatTime(sec.start)} - ${formatTime(sec.end)}) • Drop a light here to snap to section start`}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{sec.name}</span>
                      {idx < show.sections.length - 1 && (
                        <div
                          className="section-resize-handle"
                          onMouseDown={(e) => startResizeSection(e, idx)}
                          title="Drag to resize section boundary"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Waveform Row */}
              <div className="waveform-row" onClick={handleTimelineClickSeek}>
                <canvas ref={waveCanvasRef} />
              </div>

              {/* Dynamic Custom Lighting Tracks */}
              {tracks.map((lane) => {
                const laneEvents = (show.events || []).filter((ev) => {
                  const assigned = trackIds.has(ev.lane) ? ev.lane : tracks[0].id;
                  return assigned === lane.id;
                });
                return (
                  <div
                    key={lane.id}
                    ref={(el) => {
                      laneRefs.current[lane.id] = el;
                    }}
                    className={`lane-row ${dragOverLane === lane.id ? 'drag-over' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverLane(lane.id);
                    }}
                    onDragLeave={() => setDragOverLane(null)}
                    onDrop={(e) => handleLaneDrop(e, lane.id)}
                    onClick={() => {
                      onSelectEvent(null);
                      setSelectedSectionId(null);
                    }}
                  >
                    {laneEvents.map((ev) => {
                      const left = ev.time * pxPerSec;
                      const tr = ev.type === 'cue' ? cueTransitions?.get(ev.id) : null;
                      const trPx = tr ? tr.transitionSec * pxPerSec : 0;
                      const width =
                        ev.type === 'cue'
                          ? Math.max(66, Math.max(trPx, (ev.duration || 1.5) * pxPerSec))
                          : Math.max(46, (ev.duration || 1.5) * pxPerSec);
                      const isSel = selectedEventId === ev.id;
                      const isHoldable = ev.type === 'hit' || (ev.type === 'accent' && ev.accentIndex === 2);
                      const trBadge = tr
                        ? tr.transitionSec <= 0.01
                          ? '⚡ SNAP'
                          : `↗ ${tr.transitionSec.toFixed(1)}s (${tr.totalBeats}bt)`
                        : null;
                      return (
                        <div
                          key={ev.id}
                          className={`event-block ${isSel ? 'selected' : ''}`}
                          style={{
                            left,
                            width,
                            background: `linear-gradient(135deg, ${ev.color || lane.accent}cc, ${ev.color || lane.accent}88)`,
                          }}
                          onMouseDown={(e) => startMoveEvent(e, ev)}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEvent(ev.id);
                            setSelectedSectionId(null);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            midiEngine.triggerEvent(ev);
                          }}
                          title={
                            tr
                              ? `${ev.label} @ ${formatTime(ev.time)} → Full @ ${formatTime(tr.endTime)} (${tr.transitionSec.toFixed(2)}s / ${tr.totalBeats} beats${tr.overrideLabel ? ` via ${tr.overrideLabel}` : ''})`
                              : `${ev.label} @ ${formatTime(ev.time)} • Drag horizontally or across tracks • Double-click to audition live`
                          }
                        >
                          {/* Exact Cue Transition Fade-In Ramp & Completion Marker */}
                          {tr && trPx >= 4 && (
                            <>
                              <div className="transition-ramp" style={{ width: Math.min(width, trPx) }} />
                              <div
                                className="transition-end-line"
                                style={{ left: Math.min(width - 1, trPx) }}
                                title={`Transition completes at ${formatTime(tr.endTime)}`}
                              />
                            </>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, position: 'relative', zIndex: 2 }}>
                            {width >= 96 && (ev.type === 'cue' || ev.type === 'hit') && (
                              <CueDiagram
                                sprite={lookupEventSprite(ev)}
                                width={58}
                                height={32}
                                style={{ border: '1px solid rgba(255,255,255,0.25)' }}
                              />
                            )}
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="event-block-title">{ev.label}</div>
                              <div className="event-block-sub">
                                {tr
                                  ? `${trBadge}${tr.overrideLabel ? ` · ${tr.overrideLabel}` : ''}`
                                  : ev.type === 'hit'
                                  ? `HOLD ${(ev.duration || 1).toFixed(1)}s`
                                  : ev.type === 'master'
                                  ? `CC7 · ${ev.masterValue}%`
                                  : formatTime(ev.time)}
                              </div>
                            </div>
                          </div>
                          {isHoldable && (
                            <div
                              className="event-resize-handle"
                              onMouseDown={(e) => startResizeEvent(e, ev)}
                              title="Drag to adjust hold duration"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {/* Live Playhead */}
              <div className="playhead-line" style={{ left: currentTime * pxPerSec }}>
                <div className="playhead-cap" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Inspector Bar */}
      <div className="inspector-bar">
        {selectedEvent ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 3,
                  background: selectedEvent.color || '#38bdf8',
                }}
              />
              <strong>{selectedEvent.label}</strong>
              <span style={{ color: '#64748b' }}>|</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: '#94a3b8' }}>
                Time (s)
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  style={{ width: 68 }}
                  value={selectedEvent.time}
                  onChange={(e) => {
                    const v = Math.max(0, Math.min(duration, Number(e.target.value) || 0));
                    onUpdateShow({
                      ...show,
                      events: show.events.map((ev) => (ev.id === selectedEvent.id ? { ...ev, time: v } : ev)),
                    });
                  }}
                />
              </label>

              <button
                className="btn btn-sm"
                onClick={snapSelectedToPlayhead}
                style={{ borderColor: 'rgba(56,189,248,0.5)', color: '#7dd3fc' }}
                title="Snap selected item directly to the timeline playhead cursor (Shortcut: S)"
              >
                <Magnet size={13} />
                Snap to Cursor
              </button>

              {selectedEvent.type === 'cue' && cueTransitions?.get(selectedEvent.id) && (() => {
                const tr = cueTransitions.get(selectedEvent.id);
                return (
                  <span
                    style={{
                      fontSize: 11.5,
                      padding: '3px 8px',
                      borderRadius: 5,
                      background: 'rgba(251, 191, 36, 0.14)',
                      border: '1px solid rgba(251, 191, 36, 0.4)',
                      color: '#fde68a',
                      fontWeight: 600,
                    }}
                  >
                    {tr.transitionSec <= 0.01
                      ? '⚡ Instant Snap (0s)'
                      : `Transition: ${formatTime(tr.startTime)} → ${formatTime(tr.endTime)} (${tr.transitionSec.toFixed(1)}s · ${tr.totalBeats} bt${tr.overrideLabel ? ` · ${tr.overrideLabel}` : ''})`}
                  </span>
                );
              })()}

              {(selectedEvent.type === 'hit' ||
                (selectedEvent.type === 'accent' && selectedEvent.accentIndex === 2)) && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: '#94a3b8' }}>
                  Hold (s)
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    className="input"
                    style={{ width: 60 }}
                    value={selectedEvent.duration || 1.0}
                    onChange={(e) => {
                      const v = Math.max(0.1, Number(e.target.value) || 0.5);
                      onUpdateShow({
                        ...show,
                        events: show.events.map((ev) =>
                          ev.id === selectedEvent.id ? { ...ev, duration: v } : ev
                        ),
                      });
                    }}
                  />
                </label>
              )}

              {selectedEvent.type === 'master' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                  Level
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={selectedEvent.masterValue ?? 100}
                    onChange={(e) => {
                      const pct = Number(e.target.value);
                      onUpdateShow({
                        ...show,
                        events: show.events.map((ev) =>
                          ev.id === selectedEvent.id
                            ? { ...ev, masterValue: pct, label: `Master ${pct}%` }
                            : ev
                        ),
                      });
                    }}
                  />
                  <span>{selectedEvent.masterValue ?? 100}%</span>
                </label>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button className="btn btn-sm" onClick={copySelectedEvent} title="Copy item (Ctrl+C)">
                <Copy size={13} />
                Copy
              </button>
              {clipboardEvent && (
                <button className="btn btn-sm" onClick={pasteClipboardEvent} title="Paste at playhead (Ctrl+V)">
                  <ClipboardPaste size={13} />
                  Paste
                </button>
              )}
              <button className="btn btn-sm" onClick={() => midiEngine.triggerEvent(selectedEvent)}>
                <Zap size={13} />
                Audition
              </button>
              <button
                className="btn btn-sm btn-danger"
                onClick={() => {
                  onUpdateShow({
                    ...show,
                    events: show.events.filter((ev) => ev.id !== selectedEvent.id),
                  });
                  onSelectEvent(null);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </>
        ) : selectedSection ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 700 }}>SECTION</span>
              <input
                className="input"
                style={{ width: 150, fontWeight: 600 }}
                value={selectedSection.name}
                onChange={(e) => {
                  const name = e.target.value;
                  onUpdateShow({
                    ...show,
                    sections: show.sections.map((s) =>
                      s.id === selectedSection.id ? { ...s, name, color: getSectionColor(name) } : s
                    ),
                  });
                }}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                {SECTION_TYPES.map((st) => (
                  <button
                    key={st.id}
                    className="btn btn-sm"
                    style={{
                      padding: '3px 7px',
                      borderColor: `${st.color}66`,
                      color: st.color,
                    }}
                    onClick={() =>
                      onUpdateShow({
                        ...show,
                        sections: show.sections.map((s) =>
                          s.id === selectedSection.id ? { ...s, name: st.label, color: st.color } : s
                        ),
                      })
                    }
                  >
                    {st.label}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: 11.5, color: '#64748b' }}>
                {formatTime(selectedSection.start)} – {formatTime(selectedSection.end)}
              </span>
            </div>
            <button
              className="btn btn-sm btn-danger"
              disabled={(show.sections || []).length <= 1}
              onClick={() => deleteSection(selectedSection.id)}
            >
              <Trash2 size={13} />
              Merge / Remove
            </button>
          </>
        ) : (
          <>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              <strong>Shortcuts:</strong> <code>Ctrl+C</code> Copy · <code>Ctrl+V</code> Paste at
              cursor · <code>S</code> Snap selected to cursor · Double-click any track name to rename.
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b' }}>
              {tracks.length} tracks · {(show.sections || []).length} sections · {(show.events || []).length} events
            </div>
          </>
        )}
      </div>

      {showSectionModal && (
        <div className="modal-backdrop" onClick={() => setShowSectionModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 800 }}>Import External Song Sections</h3>
                <p style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 2 }}>
                  Load a <code>.sections.json</code>, Audacity <code>.txt</code> label track, DAW{' '}
                  <code>.csv</code>, or paste timestamps directly below.
                </p>
              </div>
              <button className="btn btn-icon" onClick={() => setShowSectionModal(false)}>
                <X size={14} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" onClick={handleBrowseSectionsFile}>
                <FileText size={14} />
                Browse Section File (.json / .txt / .csv)
              </button>
            </div>

            <textarea
              className="input"
              style={{
                width: '100%',
                height: 210,
                fontFamily: 'Cascadia Mono, Consolas, monospace',
                fontSize: 12,
                resize: 'vertical',
                padding: 10,
                lineHeight: 1.45,
              }}
              placeholder={`Paste timestamps, Audacity labels, CSV, or JSON here, e.g.:\n0:00 - 0:18 Synth Intro\n0:18 - 0:28 Intro Drop\n0:28 - 0:38 Main Riff\n0:38 - 0:57 Verse 1\n1:05 - 1:27 Chorus 1`}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />

            {sectionError && (
              <div style={{ color: '#fda4af', fontSize: 12, fontWeight: 600 }}>{sectionError}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setShowSectionModal(false)}>
                Cancel
              </button>
              <button
                className="btn btn-emerald"
                disabled={!pasteText.trim()}
                onClick={handleApplyPastedSections}
              >
                Apply Pasted Sections
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
