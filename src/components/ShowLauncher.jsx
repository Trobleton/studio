import React from 'react';
import {
  Play,
  Pause,
  Square,
  Edit3,
  Download,
  FileAudio,
  Trash2,
  Zap,
  ShieldAlert,
  Sun,
  RotateCcw,
  Plus,
  Volume2,
  VolumeX,
  FolderOpen,
  FolderSearch,
  FolderX,
  Package,
  Send,
  Inbox,
} from 'lucide-react';
import { midiEngine } from '../lib/kohadaMidi';
import ShowReadiness from './ShowReadiness';
import CueDiagram from './CueDiagram';

function fmt(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function ShowLauncher({
  shows,
  asset, midiReady, onInspectItem, onRehearse,
  activeShow,
  isPlaying,
  currentTime,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  lastTriggeredEvent,
  liveStageState,
  onLaunchShow,
  onPlayPause,
  onStop,
  onEditShow,
  onDeleteShow,
  onExportKShow,
  onExportMidi,
  onExportBundle,
  onNewShow,
  onImportKShow,
  missingProjects = [],
  onOpenProject,
  onLocateProject,
  onForgetProject,
  onOpenShared,
  onSendProject,
}) {
  const [checking, setChecking] = React.useState(null);
  const currentSection = activeShow?.sections?.find(
    (s) => currentTime >= s.start && currentTime < s.end
  );
  const nextEvent = (activeShow?.events || []).find((e) => e.time > currentTime);
  const pct = activeShow?.duration ? Math.min(100, (currentTime / activeShow.duration) * 100) : 0;

  return (
    <div className="launcher-view">
      {checking && <ShowReadiness show={checking} asset={asset} midiReady={midiReady}
        onClose={() => setChecking(null)} onOpen={onInspectItem} onRehearse={onRehearse} />}
      {/* Header Row */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.2px' }}>
            One-Click Show Launcher
          </h1>
          <p style={{ color: '#94a3b8', fontSize: 12.5, marginTop: 2 }}>
            Launch any programmed Kohada LX stage show at the click of a button — plays the song and
            fires every MIDI lighting cue in sync.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {onOpenProject && (
            <button className="btn" onClick={onOpenProject} data-testid="open-project"
              title="Open a project folder (also how a moved project is reopened)">
              <FolderOpen size={14} />
              Open Project…
            </button>
          )}
          {onOpenShared && (
            <button className="btn" onClick={onOpenShared} data-testid="open-shared"
              title="Open a .kproject or .ksong file someone sent you">
              <Inbox size={14} />
              Open Shared File…
            </button>
          )}
          <button className="btn" onClick={onImportKShow}>
            <Download size={14} />
            Import .kshow
          </button>
          <button className="btn btn-primary" onClick={onNewShow}>
            <Plus size={14} />
            Program New Show
          </button>
        </div>
      </div>

      {/* Live Stage Deck */}
      <div className="now-playing-banner">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div className="stage-preview-frame">
              <CueDiagram
                sprite={liveStageState?.activeSprite || null}
                width={154}
                height={84}
                colorTint={liveStageState?.colorTint || null}
                masterPct={liveStageState?.masterPct ?? 100}
                blackout={!!liveStageState?.blackout}
                whiteHouse={!!liveStageState?.whiteHouse}
                strobe={!!liveStageState?.strobe}
              />
            </div>
            <button
              className={`btn ${isPlaying ? 'btn-danger' : 'btn-emerald'}`}
              style={{ height: 42, padding: '0 18px', fontSize: 13.5 }}
              disabled={!activeShow?.audioPath}
              onClick={onPlayPause}
            >
              {isPlaying ? <Pause size={16} /> : <Play size={16} />}
              {isPlaying ? 'PAUSE SHOW' : 'PLAY'}
            </button>
            <button
              className="btn"
              style={{ height: 42, padding: '0 14px' }}
              disabled={!activeShow?.audioPath}
              onClick={onStop}
            >
              <Square size={15} />
              STOP
            </button>

            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>
                {activeShow?.title || 'No Show Loaded'}
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', display: 'flex', gap: 12, marginTop: 2 }}>
                <span>
                  Section:{' '}
                  <strong style={{ color: currentSection?.color || '#38bdf8' }}>
                    {currentSection?.name || '—'}
                  </strong>
                </span>
                <span>
                  Active Cue:{' '}
                  <strong style={{ color: '#e2e8f0' }}>{lastTriggeredEvent?.label || 'Idle'}</strong>
                </span>
                {nextEvent && (
                  <span>
                    Next: <strong style={{ color: '#a5b4fc' }}>{nextEvent.label}</strong> in{' '}
                    {Math.max(0, nextEvent.time - currentTime).toFixed(1)}s
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Emergency Live Stage Overrides & Volume */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div className="volume-pill" title="Playback Volume">
              <button
                className="btn btn-icon"
                style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
                onClick={onToggleMute}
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
                style={{ width: 68, accentColor: '#38bdf8' }}
              />
            </div>
            <button
              className="btn btn-sm"
              onClick={() => midiEngine.triggerEvent({ type: 'accent', accentIndex: 0 })}
              title="Toggle Kohada LX WHITE (House Light)"
            >
              <Sun size={13} />
              WHITE
            </button>
            <button
              className="btn btn-sm btn-danger"
              onClick={() => midiEngine.triggerEvent({ type: 'accent', accentIndex: 1 })}
              title="Toggle Kohada LX BLACKOUT"
            >
              <ShieldAlert size={13} />
              BLACKOUT
            </button>
            <button
              className="btn btn-sm"
              onClick={() => midiEngine.triggerEvent({ type: 'release' })}
              title="Send RELEASE ALL to Kohada LX"
            >
              <RotateCcw size={13} />
              RELEASE ALL
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontFamily: 'monospace', fontSize: 12, color: '#7dd3fc', width: 42 }}>
            {fmt(currentTime)}
          </span>
          <div className="progress-track" style={{ flex: 1 }}>
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <span style={{ fontFamily: 'monospace', fontSize: 12, color: '#64748b', width: 42 }}>
            {fmt(activeShow?.duration || 0)}
          </span>
        </div>
      </div>

      {missingProjects.length > 0 && (
        <div data-testid="missing-projects" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {missingProjects.map((m) => (
            <div key={m.id} data-testid="missing-project" style={{ display: 'flex', alignItems: 'center', gap: 10,
              padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(245,158,11,0.45)',
              background: 'rgba(245,158,11,0.08)' }}>
              <FolderX size={16} color="#f59e0b" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#fde68a' }}>
                  {m.title || 'Project'} · project folder not found
                </div>
                <div style={{ fontSize: 11.5, color: '#94a3b8', overflowWrap: 'anywhere' }}>
                  {m.projectDir} · {m.projectProblem}
                </div>
              </div>
              <button className="btn btn-sm" onClick={() => onLocateProject(m)}
                title="Pick the folder this project was moved to">
                <FolderSearch size={13} /> Locate…
              </button>
              <button className="btn btn-sm" onClick={() => onForgetProject(m)}
                title="Remove from this list (nothing on disk is deleted)">
                Forget
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Saved Shows Grid */}
      {shows.length === 0 ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#64748b',
            border: '1px dashed #273043',
            borderRadius: 12,
            padding: 40,
            gap: 10,
          }}
        >
          <Zap size={32} color="#38bdf8" />
          <div style={{ fontSize: 15, fontWeight: 700, color: '#e2e8f0' }}>No Saved Shows Yet</div>
          <div style={{ fontSize: 12.5, maxWidth: 420, textAlign: 'center' }}>
            Switch to the Timeline Editor, import a song, drag and drop your Kohada LX lights into
            the sections, and click <strong>Save Show</strong> to add it to your one-click launchpad!
          </div>
        </div>
      ) : (
        <div className="shows-grid">
          {shows.map((s) => {
            const isActive = activeShow?.id === s.id;
            return (
              <div key={s.projectDir || s.id} className={`show-card ${isActive ? 'active-show' : ''}`}
                data-testid="show-card" data-project-dir={s.projectDir || ''}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: '#fff',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.title || 'Untitled Show'}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: '#64748b',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        marginTop: 2,
                      }}
                    >
                      {s.audioName || 'No audio linked'}
                    </div>
                    <div
                      title={s.projectDir || 'Saved in the old library. Open it and press Ctrl+S to give it a project folder.'}
                      style={{
                        fontSize: 10.5,
                        color: s.projectDir ? '#7dd3fc' : '#64748b',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        marginTop: 2,
                      }}
                    >
                      {s.projectDir ? `Project: ${s.projectDir}` : 'Library show (no project folder yet)'}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '3px 7px',
                      borderRadius: 5,
                      background: 'rgba(56,189,248,0.14)',
                      color: '#7dd3fc',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {s.bpm || 128} BPM
                  </span>
                </div>

                {/* Mini Section Color Bar */}
                <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', gap: 2 }}>
                  {(s.sections || []).map((sec) => {
                    const wPct = s.duration ? ((sec.end - sec.start) / s.duration) * 100 : 10;
                    return (
                      <div
                        key={sec.id}
                        style={{
                          width: `${wPct}%`,
                          background: sec.color || '#38bdf8',
                          opacity: 0.85,
                        }}
                        title={sec.name}
                      />
                    );
                  })}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: '#94a3b8' }}>
                  <span>{fmt(s.duration || 0)}</span>
                  <span>{(s.sections || []).length} sections</span>
                  <span>{(s.events || []).length} light cues</span>
                </div>

                <button className="btn" onClick={() => setChecking(s)} disabled={isPlaying}
                  title={isPlaying ? 'Stop playback to check this show' : 'Check audio, lighting and MIDI'}>
                  <ShieldAlert size={14} /> Preflight &amp; rehearse
                </button>
                <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                  <button
                    className="btn btn-emerald"
                    style={{ flex: 1, justifyContent: 'center', padding: '8px 10px' }}
                    onClick={() => onLaunchShow(s)}
                  >
                    <Play size={14} />
                    {isActive && isPlaying ? 'RESTART SHOW' : 'LAUNCH SHOW'}
                  </button>
                  <button className="btn btn-icon" onClick={() => onEditShow(s)} title="Edit in Timeline">
                    <Edit3 size={14} />
                  </button>
                  {onSendProject && (
                    <button className="btn btn-icon" onClick={() => onSendProject(s)} data-testid="send-project"
                      title="Send this project to someone (.kproject)">
                      <Send size={14} />
                    </button>
                  )}
                  {onExportBundle && (
                    <button
                      className="btn btn-icon"
                      onClick={() => onExportBundle(s)}
                      title="Export Show Bundle (.kshowbundle) for Unity"
                    >
                      <Package size={14} />
                    </button>
                  )}
                  <button className="btn btn-icon" onClick={() => onExportMidi(s)} title="Export Standard MIDI (.mid)">
                    <FileAudio size={14} />
                  </button>
                  <button className="btn btn-icon" onClick={() => onExportKShow(s)} title="Export Show File (.kshow.json)">
                    <Download size={14} />
                  </button>
                  {s.projectDir && onForgetProject ? (
                    <button className="btn btn-icon" onClick={() => onForgetProject(s)}
                      title="Remove from this list (the project folder and its files stay on disk)">
                      <FolderX size={14} />
                    </button>
                  ) : (
                    <button className="btn btn-icon btn-danger" onClick={() => onDeleteShow(s.id)} title="Delete Show">
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
