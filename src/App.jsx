import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Sparkles,
  Sliders,
  Rocket,
  Radio,
  Upload,
  Save,
  Download,
  FileAudio,
} from 'lucide-react';
import LightPalette from './components/LightPalette';
import TimelineEditor from './components/TimelineEditor';
import ShowLauncher from './components/ShowLauncher';
import MidiSetupView from './components/MidiSetupView';
import { midiEngine, ROW_META, COLOR_CHIPS } from './lib/kohadaMidi';
import { analyzeAudioBuffer } from './lib/audioAnalyzer';
import { buildMidiFileBytes } from './lib/midiExporter';
import { computeCueTransitions } from './lib/transitionMath';

function createEmptyShow() {
  return {
    id: `show_${Date.now()}`,
    title: 'Untitled Kohada Show',
    audioPath: '',
    audioName: '',
    duration: 0,
    bpm: 128,
    sections: [],
    events: [],
    updatedAt: Date.now(),
  };
}

function createFallbackKohadaShow() {
  const rowNames = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'];
  const pages = Array.from({ length: 4 }, (_, p) => ({
    index: p,
    name: `PAGE ${p + 1}`,
    cues: Array.from({ length: 32 }, (_, s) => {
      const row = Math.floor(s / 8);
      return {
        page: p,
        slot: s,
        row,
        col: s % 8,
        category: rowNames[row],
        cueId: `P${p + 1}_C${s + 1}`,
        name: `${rowNames[row]} ${(s % 8) + 1}`,
        empty: false,
      };
    }),
    hits: Array.from({ length: 8 }, (_, h) => ({
      page: p,
      index: h,
      cueId: `P${p + 1}_H${h + 1}`,
      name: `HIT ${h + 1}`,
      empty: false,
    })),
  }));
  return { showName: 'Generic Kohada Grid', sourcePath: '', pages };
}

export default function App() {
  const [activeTab, setActiveTab] = useState('editor'); // editor | launcher | midi
  const [kohadaShow, setKohadaShow] = useState(null);
  const [savedShows, setSavedShows] = useState([]);
  const [show, setShow] = useState(createEmptyShow);
  const [peaks, setPeaks] = useState([]);
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [hoverPreview, setHoverPreview] = useState(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [lastTriggeredEvent, setLastTriggeredEvent] = useState(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);

  // MIDI state
  const [midiOutputs, setMidiOutputs] = useState([]);
  const [selectedPortId, setSelectedPortId] = useState('');
  const [midiLogs, setMidiLogs] = useState([]);
  const [sendGoAfterTile, setSendGoAfterTile] = useState(false);

  // Toast
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef(null);

  // Audio playback refs
  const audioBufferRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const volumeRef = useRef(0.85);
  const mutedRef = useRef(false);
  const playStartCtxTimeRef = useRef(0);
  const playOffsetRef = useRef(0);
  const rafRef = useRef(null);
  const firedEventIdsRef = useRef(new Set());
  const showRef = useRef(show);
  const sendGoRef = useRef(sendGoAfterTile);

  useEffect(() => {
    showRef.current = show;
  }, [show]);

  useEffect(() => {
    sendGoRef.current = sendGoAfterTile;
  }, [sendGoAfterTile]);

  useEffect(() => {
    volumeRef.current = volume;
    mutedRef.current = muted;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = muted ? 0 : volume;
    }
  }, [volume, muted]);

  const handleVolumeChange = useCallback((val) => {
    const clamped = Math.max(0, Math.min(1, val));
    setVolume(clamped);
    if (clamped > 0 && mutedRef.current) {
      setMuted(false);
    }
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => !prev);
  }, []);

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3000);
  }, []);

  // Initialize MIDI, default KohadaShow asset, config, and saved shows
  useEffect(() => {
    let unsubPorts = () => {};
    let unsubLogs = () => {};

    async function boot() {
      const api = window.kohadaAPI;
      const cfg = api ? await api.loadConfig() : {};
      if (typeof cfg.sendGoAfterTile === 'boolean') {
        setSendGoAfterTile(cfg.sendGoAfterTile);
      }

      // MIDI init
      try {
        await midiEngine.init();
        const chosen = midiEngine.autoSelectBestOutput(cfg.midiPortName);
        setMidiOutputs(midiEngine.getOutputs());
        if (chosen) setSelectedPortId(chosen.id);
      } catch (err) {
        console.error('MIDI init warning:', err);
      }

      unsubPorts = midiEngine.onPortsChange((outputs, selId) => {
        setMidiOutputs(outputs);
        setSelectedPortId(selId || '');
      });
      unsubLogs = midiEngine.onLog((entry) => {
        setMidiLogs((prev) => [entry, ...prev].slice(0, 120));
      });

      // Load default KohadaLX_PresetShow.asset from Unity project
      if (api) {
        const parsed = await api.loadDefaultKohadaShow();
        setKohadaShow(parsed || createFallbackKohadaShow());
        const list = await api.listShows();
        setSavedShows(list || []);
      } else {
        setKohadaShow(createFallbackKohadaShow());
      }
    }

    boot();
    return () => {
      unsubPorts();
      unsubLogs();
    };
  }, []);

  // Stop audio helper
  const stopAudioInternal = useCallback((resetTime = false) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
      } catch {}
      sourceNodeRef.current = null;
    }
    midiEngine.releaseAllHolds();
    setIsPlaying(false);
    if (resetTime) {
      playOffsetRef.current = 0;
      setCurrentTime(0);
      firedEventIdsRef.current.clear();
      setLastTriggeredEvent(null);
    }
  }, []);

  // Start playback from a given offset in seconds
  const startPlaybackFrom = useCallback(
    async (offsetSec = 0) => {
      const buf = audioBufferRef.current;
      if (!buf) {
        showToast('No audio loaded for this show.');
        return;
      }

      stopAudioInternal(false);

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const clampedOffset = Math.max(0, Math.min(buf.duration - 0.05, offsetSec));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      if (!gainNodeRef.current || gainNodeRef.current.context !== ctx) {
        gainNodeRef.current = ctx.createGain();
        gainNodeRef.current.connect(ctx.destination);
      }
      gainNodeRef.current.gain.value = mutedRef.current ? 0 : volumeRef.current;
      src.connect(gainNodeRef.current);

      // Mark events strictly before start offset as already fired
      firedEventIdsRef.current.clear();
      for (const ev of showRef.current.events || []) {
        if (ev.time < clampedOffset - 0.02) {
          firedEventIdsRef.current.add(ev.id);
        }
      }

      playOffsetRef.current = clampedOffset;
      playStartCtxTimeRef.current = ctx.currentTime;
      sourceNodeRef.current = src;

      src.onended = () => {
        if (sourceNodeRef.current === src) {
          stopAudioInternal(true);
        }
      };

      src.start(0, clampedOffset);
      setIsPlaying(true);

      const tick = () => {
        if (!sourceNodeRef.current || !audioCtxRef.current) return;
        const elapsed =
          playOffsetRef.current + (audioCtxRef.current.currentTime - playStartCtxTimeRef.current);
        setCurrentTime(elapsed);

        // Dispatch any MIDI events whose timestamp has been reached
        const events = showRef.current.events || [];
        for (const ev of events) {
          if (!firedEventIdsRef.current.has(ev.id) && ev.time <= elapsed + 0.015) {
            firedEventIdsRef.current.add(ev.id);
            midiEngine.triggerEvent(ev, { sendGoAfterTile: sendGoRef.current });
            setLastTriggeredEvent(ev);
          }
        }

        if (elapsed >= buf.duration) {
          stopAudioInternal(true);
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    },
    [stopAudioInternal, showToast]
  );

  const handlePlayPause = useCallback(() => {
    if (isPlaying) {
      const elapsed =
        playOffsetRef.current +
        (audioCtxRef.current ? audioCtxRef.current.currentTime - playStartCtxTimeRef.current : 0);
      stopAudioInternal(false);
      playOffsetRef.current = elapsed;
      setCurrentTime(elapsed);
    } else {
      startPlaybackFrom(playOffsetRef.current || currentTime);
    }
  }, [isPlaying, currentTime, stopAudioInternal, startPlaybackFrom]);

  const handleSeek = useCallback(
    (newTime) => {
      const clamped = Math.max(0, Math.min(show.duration || 0, newTime));
      playOffsetRef.current = clamped;
      setCurrentTime(clamped);
      if (isPlaying) {
        startPlaybackFrom(clamped);
      }
    },
    [show.duration, isPlaying, startPlaybackFrom]
  );

  // Load audio file from disk and decode
  const loadAudioFromPath = useCallback(
    async (filePath, fileName, preserveShowData = null) => {
      setIsLoadingAudio(true);
      try {
        const rawBuf = await window.kohadaAPI.readAudioFile(filePath);
        const analysis = await analyzeAudioBuffer(rawBuf);
        audioBufferRef.current = analysis.audioBuffer;
        setPeaks(analysis.peaks);
        playOffsetRef.current = 0;
        setCurrentTime(0);

        if (preserveShowData) {
          setShow({
            ...preserveShowData,
            duration: preserveShowData.duration || analysis.duration,
          });
        } else {
          const cleanTitle = (fileName || 'New Show').replace(/\.[^.]+$/, '');
          setShow({
            id: `show_${Date.now()}`,
            title: cleanTitle,
            audioPath: filePath,
            audioName: fileName,
            duration: Number(analysis.duration.toFixed(2)),
            bpm: analysis.bpm,
            sections: analysis.sections,
            events: [],
            updatedAt: Date.now(),
          });
          showToast(
            `Imported "${cleanTitle}" — ${analysis.bpm} BPM, ${analysis.sections.length} sections detected!`
          );
        }
        return true;
      } catch (err) {
        console.error(err);
        showToast(`Failed to load audio: ${err.message}`);
        return false;
      } finally {
        setIsLoadingAudio(false);
      }
    },
    [showToast]
  );

  const handleImportAudio = async () => {
    stopAudioInternal(true);
    const picked = await window.kohadaAPI.openAudioDialog();
    if (!picked) return;
    await loadAudioFromPath(picked.filePath, picked.fileName, null);
    setActiveTab('editor');
  };

  const handleImportKohadaAsset = async () => {
    try {
      const parsed = await window.kohadaAPI.openKohadaAssetDialog();
      if (!parsed) return;
      setKohadaShow(parsed);
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, kohadaAssetPath: parsed.sourcePath });
      showToast(`Loaded Kohada Show: ${parsed.showName} (${parsed.pages.length} pages)`);
    } catch (err) {
      showToast(`Could not parse .asset: ${err.message}`);
    }
  };

  const handleSaveShow = async () => {
    if (!show.audioPath) {
      showToast('Import a song before saving a show.');
      return;
    }
    const saved = await window.kohadaAPI.saveShow(show);
    setShow(saved);
    const list = await window.kohadaAPI.listShows();
    setSavedShows(list);
    showToast(`Saved "${saved.title}" to Show Launcher!`);
  };

  const handleDeleteShow = async (id) => {
    await window.kohadaAPI.deleteShow(id);
    const list = await window.kohadaAPI.listShows();
    setSavedShows(list);
    showToast('Show deleted.');
  };

  const handleLaunchShow = async (targetShow) => {
    stopAudioInternal(true);
    midiEngine.setTrackedPage(0);
    if (show.id !== targetShow.id || !audioBufferRef.current) {
      const ok = await loadAudioFromPath(targetShow.audioPath, targetShow.audioName, targetShow);
      if (!ok) return;
    }
    // Wait one tick so showRef updates before starting playback
    showRef.current = targetShow;
    await startPlaybackFrom(0);
    showToast(`Launched "${targetShow.title}" live to Kohada LX!`);
  };

  const handleEditShow = async (targetShow) => {
    stopAudioInternal(true);
    if (targetShow.audioPath) {
      await loadAudioFromPath(targetShow.audioPath, targetShow.audioName, targetShow);
    } else {
      setShow(targetShow);
    }
    setActiveTab('editor');
  };

  const handleExportKShow = async (targetShow = show) => {
    const outPath = await window.kohadaAPI.exportKShow(targetShow);
    if (outPath) showToast(`Exported show to ${outPath}`);
  };

  const handleImportKShow = async () => {
    const imported = await window.kohadaAPI.importKShow();
    if (!imported) return;
    const saved = await window.kohadaAPI.saveShow(imported);
    const list = await window.kohadaAPI.listShows();
    setSavedShows(list);
    await handleEditShow(saved);
    showToast(`Imported "${saved.title}"!`);
  };

  const handleExportMidi = async (targetShow = show) => {
    const bytes = buildMidiFileBytes(targetShow, midiEngine.midiMap);
    const outPath = await window.kohadaAPI.exportMidi({
      title: targetShow.title,
      bytes,
    });
    if (outPath) showToast(`Exported Standard MIDI (.mid) to ${outPath}`);
  };

  // Auto-plan: drops mood-appropriate Kohada LX cues at the start of every section!
  const handleAutoFillCues = () => {
    if (!show.sections?.length || !kohadaShow?.pages?.length) return;
    const page0 = kohadaShow.pages[0];
    const rowBySection = (name) => {
      const l = (name || '').toLowerCase();
      if (l.includes('intro') || l.includes('outro') || l.includes('break')) return 0; // AMBIENT
      if (l.includes('build')) return 1; // BUILD
      if (l.includes('drop') || l.includes('chorus')) return 2; // DROP
      return 3; // GROOVE
    };

    const rowOffsets = [0, 0, 0, 0];
    const generated = show.sections.map((sec, idx) => {
      const row = rowBySection(sec.name);
      const candidates = page0.cues.filter((c) => c.row === row && !c.empty);
      const pick = candidates[rowOffsets[row] % Math.max(1, candidates.length)] || page0.cues[0];
      rowOffsets[row]++;
      const rm = ROW_META[row] || ROW_META[0];
      return {
        id: `evt_auto_${Date.now()}_${idx}`,
        type: 'cue',
        lane: 'cues',
        page: pick.page,
        slot: pick.slot,
        category: pick.category,
        label: pick.name,
        color: rm.color,
        time: Number((sec.start || 0).toFixed(3)),
        duration: 2.5,
      };
    });

    setShow((prev) => ({
      ...prev,
      events: [...prev.events.filter((e) => e.lane !== 'cues'), ...generated].sort(
        (a, b) => a.time - b.time
      ),
    }));
    showToast(`Auto-planned ${generated.length} Kohada LX cues across your song sections!`);
  };

  const handleQuickAddEvent = (payload) => {
    if (!show.audioPath) return;
    const newEvt = {
      ...payload,
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: Number(currentTime.toFixed(2)),
    };
    setShow((prev) => ({
      ...prev,
      events: [...prev.events, newEvt].sort((a, b) => a.time - b.time),
    }));
    setSelectedEventId(newEvt.id);
  };

  const handleSelectMidiPort = async (portId) => {
    midiEngine.selectOutput(portId);
    setSelectedPortId(portId);
    const chosen = midiEngine.getOutputs().find((o) => o.id === portId);
    const cfg = await window.kohadaAPI.loadConfig();
    await window.kohadaAPI.saveConfig({ ...cfg, midiPortName: chosen?.name || '' });
    if (chosen) showToast(`Connected MIDI Output: ${chosen.name}`);
  };

  const handleToggleSendGo = async (checked) => {
    setSendGoAfterTile(checked);
    const cfg = await window.kohadaAPI.loadConfig();
    await window.kohadaAPI.saveConfig({ ...cfg, sendGoAfterTile: checked });
  };

  const isMidiConnected = !!midiOutputs.find((o) => o.id === selectedPortId);

  const cueTransitions = useMemo(
    () => computeCueTransitions(show.events, show.bpm, kohadaShow),
    [show.events, show.bpm, kohadaShow]
  );

  // Compute live visual stage state at the current playhead time (including live cue crossfade)
  const liveStageState = useMemo(() => {
    const events = [...(show.events || [])].sort((a, b) => a.time - b.time);
    let prevCue = null;
    let activeCue = null;
    let activeHit = null;
    let colorTint = null;
    let masterPct = 100;
    let blackout = false;
    let whiteHouse = false;
    let strobe = false;

    for (const ev of events) {
      if (ev.time > currentTime + 0.02) break;
      if (ev.type === 'cue') {
        prevCue = activeCue;
        activeCue = ev;
      } else if (ev.type === 'hit') {
        if (currentTime <= ev.time + (ev.duration || 1.0)) {
          activeHit = ev;
        }
      } else if (ev.type === 'color') {
        colorTint = ev.colorIndex === 11 ? null : COLOR_CHIPS[ev.colorIndex]?.hex || null;
      } else if (ev.type === 'master') {
        masterPct = ev.masterValue ?? 100;
      } else if (ev.type === 'accent') {
        if (ev.accentIndex === 0) {
          whiteHouse = !whiteHouse;
          if (whiteHouse) blackout = false;
        } else if (ev.accentIndex === 1) {
          blackout = !blackout;
          if (blackout) whiteHouse = false;
        } else if (ev.accentIndex === 2) {
          if (currentTime <= ev.time + (ev.duration || 1.0)) {
            strobe = true;
          }
        }
      } else if (ev.type === 'release') {
        colorTint = null;
        blackout = false;
        whiteHouse = false;
        strobe = false;
      }
    }

    const resolveSprite = (ev) => {
      if (!ev || !kohadaShow?.pages) return null;
      const p = kohadaShow.pages[ev.page ?? 0];
      if (!p) return null;
      if (ev.type === 'hit') return p.hits?.[ev.hitIndex ?? 0]?.sprite || null;
      if (ev.type === 'cue') return p.cues?.[ev.slot ?? 0]?.sprite || null;
      return null;
    };

    const activeSprite = resolveSprite(activeHit) || resolveSprite(activeCue);
    const prevSprite = !activeHit && prevCue ? resolveSprite(prevCue) : null;

    // Live transition progress for the active cue
    let isTransitioning = false;
    let transitionProgress = 1;
    let transitionRemainingSec = 0;
    let transitionTotalSec = 0;
    if (!activeHit && activeCue) {
      const tr = cueTransitions.get(activeCue.id);
      if (tr && tr.transitionSec > 0.05) {
        const elapsed = currentTime - tr.startTime;
        if (elapsed >= 0 && elapsed < tr.transitionSec) {
          isTransitioning = true;
          transitionProgress = Math.max(0, Math.min(1, elapsed / tr.transitionSec));
          transitionRemainingSec = Math.max(0, tr.transitionSec - elapsed);
          transitionTotalSec = tr.transitionSec;
        }
      }
    }

    return {
      activeCue,
      activeHit,
      activeSprite,
      prevSprite,
      isTransitioning,
      transitionProgress,
      transitionRemainingSec,
      transitionTotalSec,
      colorTint,
      masterPct,
      blackout,
      whiteHouse,
      strobe,
    };
  }, [show.events, currentTime, kohadaShow, cueTransitions]);

  return (
    <div className="app-shell">
      {/* Top Navigation Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-badge">
            <Sparkles size={16} />
          </div>
          <span>Kohada Show Studio</span>
        </div>

        <nav className="nav-tabs">
          <button
            className={`nav-tab ${activeTab === 'editor' ? 'active' : ''}`}
            onClick={() => setActiveTab('editor')}
          >
            <Sliders size={14} />
            Timeline Editor
          </button>
          <button
            className={`nav-tab ${activeTab === 'launcher' ? 'active' : ''}`}
            onClick={() => setActiveTab('launcher')}
          >
            <Rocket size={14} />
            Show Launcher ({savedShows.length})
          </button>
          <button
            className={`nav-tab ${activeTab === 'midi' ? 'active' : ''}`}
            onClick={() => setActiveTab('midi')}
          >
            <Radio size={14} />
            MIDI & Kohada Setup
          </button>
        </nav>

        <div className="topbar-right">
          <div className="midi-pill" title="Windows MIDI Output for Kohada LX">
            <span className={`status-dot ${isMidiConnected ? 'connected' : ''}`} />
            <select
              className="select"
              style={{ border: 'none', background: 'transparent', padding: '2px 4px', maxWidth: 165 }}
              value={selectedPortId}
              onChange={(e) => handleSelectMidiPort(e.target.value)}
            >
              <option value="">No MIDI Port</option>
              {midiOutputs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <button className="btn" onClick={handleImportAudio} disabled={isLoadingAudio}>
            <Upload size={13} />
            {isLoadingAudio ? 'Analyzing...' : 'Import Song'}
          </button>

          <button className="btn btn-primary" onClick={handleSaveShow} disabled={!show.audioPath}>
            <Save size={13} />
            Save Show
          </button>

          <button
            className="btn"
            onClick={() => handleExportMidi(show)}
            disabled={!show.audioPath}
            title="Export Standard MIDI File (.mid)"
          >
            <FileAudio size={13} />
            .mid
          </button>

          <button
            className="btn"
            onClick={() => handleExportKShow(show)}
            disabled={!show.audioPath}
            title="Export Portable Show File (.kshow.json)"
          >
            <Download size={13} />
            Export
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="workspace">
        {activeTab === 'editor' && (
          <>
            <LightPalette
              kohadaShow={kohadaShow}
              onImportAsset={handleImportKohadaAsset}
              onQuickAddEvent={handleQuickAddEvent}
              onHoverPreview={setHoverPreview}
            />
            <TimelineEditor
              show={show}
              kohadaShow={kohadaShow}
              peaks={peaks}
              isPlaying={isPlaying}
              currentTime={currentTime}
              volume={volume}
              muted={muted}
              onVolumeChange={handleVolumeChange}
              onToggleMute={handleToggleMute}
              liveStageState={liveStageState}
              cueTransitions={cueTransitions}
              hoverPreview={hoverPreview}
              onPlayPause={handlePlayPause}
              onStop={() => stopAudioInternal(true)}
              onSeek={handleSeek}
              onImportAudio={handleImportAudio}
              onUpdateShow={setShow}
              onAutoFillCues={handleAutoFillCues}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              onToast={showToast}
            />
          </>
        )}

        {activeTab === 'launcher' && (
          <ShowLauncher
            shows={savedShows}
            activeShow={show}
            isPlaying={isPlaying}
            currentTime={currentTime}
            volume={volume}
            muted={muted}
            onVolumeChange={handleVolumeChange}
            onToggleMute={handleToggleMute}
            lastTriggeredEvent={lastTriggeredEvent}
            liveStageState={liveStageState}
            onLaunchShow={handleLaunchShow}
            onPlayPause={handlePlayPause}
            onStop={() => stopAudioInternal(true)}
            onEditShow={handleEditShow}
            onDeleteShow={handleDeleteShow}
            onExportKShow={handleExportKShow}
            onExportMidi={handleExportMidi}
            onNewShow={() => {
              stopAudioInternal(true);
              setShow(createEmptyShow());
              setPeaks([]);
              audioBufferRef.current = null;
              setActiveTab('editor');
            }}
            onImportKShow={handleImportKShow}
          />
        )}

        {activeTab === 'midi' && (
          <MidiSetupView
            midiOutputs={midiOutputs}
            selectedPortId={selectedPortId}
            onSelectPort={handleSelectMidiPort}
            onRefreshPorts={() => setMidiOutputs(midiEngine.getOutputs())}
            midiLogs={midiLogs}
            onClearLogs={() => setMidiLogs([])}
            sendGoAfterTile={sendGoAfterTile}
            onToggleSendGo={handleToggleSendGo}
            onToast={showToast}
          />
        )}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
