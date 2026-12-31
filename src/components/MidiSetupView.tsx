import React, { useState } from 'react';
import {
  Radio,
  RefreshCw,
  CheckCircle2,
  Copy,
  Send,
  ChevronDown,
  ChevronUp,
  RotateCcw,
} from 'lucide-react';
import {
  COLOR_CHIPS,
  ACCENTS,
  FADE_PRESETS,
  SPEED_PRESETS,
  GROUP_MUTES,
  ROW_META,
  formatMidiNote,
  midiEngine,
} from '../lib/kohadaMidi';
import type { KohadaShowAsset, MidiLogEntry, MidiMap, MidiOutputInfo } from '../types/kohada';

type CoreMidiField = 'go' | 'pagePrev' | 'pageNext' | 'releaseAll' | 'direct' | 'tap' | 'sync' | 'clearQueue';

const CORE_PAIR_ITEMS: Array<{
  key: string;
  field: CoreMidiField;
  title: string;
  desc: string;
  group: string;
}> = [
  { key: 'go', field: 'go', title: 'GO (Fire Queued Cue)', desc: 'Triggers whichever cue is queued on the VRChat panel', group: 'Essential' },
  { key: 'pagePrev', field: 'pagePrev', title: 'Previous Page', desc: 'Switches Kohada LX back one cue page (Page 4 → 3 → 2 → 1)', group: 'Essential' },
  { key: 'pageNext', field: 'pageNext', title: 'Next Page', desc: 'Switches Kohada LX forward one cue page (Page 1 → 2 → 3 → 4)', group: 'Essential' },
  { key: 'release', field: 'releaseAll', title: 'Release All Overrides', desc: 'Clears active colors, blackouts, mutes & resets stage clean', group: 'Essential' },
  { key: 'direct', field: 'direct', title: 'Direct Mode Toggle', desc: 'Switches between instant firing vs. queue-then-GO mode', group: 'Optional' },
  { key: 'tap', field: 'tap', title: 'Tap BPM', desc: 'Sends a beat tap to sync Kohada LX’s internal tempo', group: 'Optional' },
  { key: 'sync', field: 'sync', title: 'Bar Sync', desc: 'Resets Kohada LX’s beat clock to Beat 1', group: 'Optional' },
  { key: 'clear', field: 'clearQueue', title: 'Clear Queue', desc: 'Cancels a queued cue before hitting GO', group: 'Optional' },
];

const ACCENT_DESCRIPTIONS: Record<number, string> = {
  0: 'Turns full bright white house lights on or off (toggle)',
  1: 'Cuts all stage lights to total darkness on or off (toggle)',
  2: 'Fires rapid stage strobe while held down (momentary)',
};

export interface MidiSetupViewProps {
  kohadaShow: KohadaShowAsset | null;
  midiOutputs: MidiOutputInfo[];
  selectedPortId: string | null;
  onSelectPort: (portId: string) => void;
  onRefreshPorts: () => void;
  midiLogs: MidiLogEntry[];
  onClearLogs: () => void;
  sendGoAfterTile: boolean;
  onToggleSendGo: (val: boolean) => void;
  onToast?: (msg: string) => void;
}

export default function MidiSetupView({
  kohadaShow,
  midiOutputs,
  selectedPortId,
  onSelectPort,
  onRefreshPorts,
  midiLogs,
  onClearLogs,
  sendGoAfterTile,
  onToggleSendGo,
  onToast,
}: MidiSetupViewProps) {
  const [wizardTab, setWizardTab] = useState('core'); // core | tiles | hits | colors | fx
  const [pairedKeys, setPairedKeys] = useState<Record<string, boolean>>({});
  const [lastSentKey, setLastSentKey] = useState<string | null>(null);
  const [showTechLog, setShowTechLog] = useState(false);

  const m: MidiMap = midiEngine.midiMap;
  const selectedPort = midiOutputs.find((p) => p.id === selectedPortId);
  const isConnected = !!selectedPort;
  const vrcFlag = `--midi=${selectedPort?.name || 'KohadaLX'}`;
  const page0 = kohadaShow?.pages?.[0];

  const markSent = (key: string, label: string) => {
    setPairedKeys((prev) => ({ ...prev, [key]: true }));
    setLastSentKey(key);
    onToast?.(`Sent pairing signal for "${label}"`);
    setTimeout(() => {
      setLastSentKey((cur) => (cur === key ? null : cur));
    }, 1200);
  };

  const sendLearnPulse = (key: string, note: number, label: string) => {
    midiEngine.sendNotePulse(note, `PAIR: ${label}`, 70);
    markSent(key, label);
  };

  const sendLearnCC = (key: string, cc: number, label: string) => {
    midiEngine.sendCC(cc, 96, `PAIR: ${label}`);
    setTimeout(() => midiEngine.sendCC(cc, 102, `PAIR: ${label}`), 45);
    markSent(key, label);
  };

  const copyFlag = () => {
    navigator.clipboard?.writeText(vrcFlag);
    onToast?.(`Copied VRChat launch option: ${vrcFlag}`);
  };

  const pairedCount = Object.keys(pairedKeys).length;

  return (
    <div className="midi-setup-scroll">
      <div className="midi-setup-inner">
        {/* Top Connection & 3-Step Guide */}
        <div className="midi-header-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span className={`status-dot ${isConnected ? 'connected' : ''}`} style={{ width: 10, height: 10 }} />
              <div>
                <h2 style={{ fontSize: 15, fontWeight: 700 }}>Connect &amp; Pair with VRChat (Kohada LX)</h2>
                <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 1 }}>
                  {isConnected
                    ? `Connected to "${selectedPort.name}" — ready to send pairing signals.`
                    : 'Select a virtual MIDI cable below (like loopMIDI) to talk to VRChat.'}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <select
                className="select"
                style={{ minWidth: 200 }}
                value={selectedPortId || ''}
                onChange={(e) => onSelectPort(e.target.value)}
              >
                <option value="">— Select Virtual MIDI Cable —</option>
                {midiOutputs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.isLoopMidi ? '(Recommended)' : ''}
                  </option>
                ))}
              </select>
              <button className="btn btn-sm" onClick={onRefreshPorts} title="Rescan Windows MIDI devices">
                <RefreshCw size={12} />
                Rescan
              </button>
              <button className="btn btn-sm" onClick={copyFlag} title="Copy VRChat Steam Launch Option">
                <Copy size={12} />
                Copy VRChat Flag
              </button>
            </div>
          </div>

          {/* 3-Step Plain-English Instructions */}
          <div className="midi-steps-row">
            <div className="midi-step-box">
              <span className="midi-step-num">1</span>
              <div>
                <strong>Launch VRChat with MIDI</strong>
                <div style={{ fontSize: 11, color: 'var(--text-1)' }}>
                  Add <code>{vrcFlag}</code> to VRChat’s Steam launch options.
                </div>
              </div>
            </div>
            <div className="midi-step-box">
              <span className="midi-step-num">2</span>
              <div>
                <strong>Click MIDI LEARN in VRChat</strong>
                <div style={{ fontSize: 11, color: 'var(--text-1)' }}>
                  Open the Kohada LX panel in-world, turn on <strong>MIDI LEARN</strong>, and click any button.
                </div>
              </div>
            </div>
            <div className="midi-step-box">
              <span className="midi-step-num">3</span>
              <div>
                <strong>Click “Pair” Below</strong>
                <div style={{ fontSize: 11, color: 'var(--text-1)' }}>
                  Click the matching card below to link it. Cards turn green once paired.
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: 'var(--text-1)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={sendGoAfterTile}
                onChange={(e) => onToggleSendGo(e.target.checked)}
              />
              Automatically press <strong>GO</strong> after each Cue Tile (leave checked unless Kohada LX Direct Mode is ON)
            </label>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {pairedCount > 0 && (
                <button className="btn btn-sm" onClick={() => setPairedKeys({})}>
                  <RotateCcw size={11} />
                  Reset Checkmarks ({pairedCount})
                </button>
              )}
              <button className="btn btn-sm" onClick={() => setShowTechLog((v) => !v)}>
                {showTechLog ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                {showTechLog ? 'Hide' : 'Show'} Technical MIDI Log ({midiLogs.length})
              </button>
            </div>
          </div>
        </div>

        {/* Category Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="nav-tabs">
            {[
              ['core', '1. Main Controls & Accents'],
              ['tiles', '2. 32 Cue Tiles (4×8 Grid)'],
              ['hits', '3. 8 HIT Pads'],
              ['colors', '4. 12 Color Chips'],
              ['fx', '5. Fade, Speed & Mutes'],
            ].map(([id, label]) => (
              <button
                key={id}
                className={`nav-tab ${wizardTab === id ? 'active' : ''}`}
                onClick={() => setWizardTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Pairing Cards */}
        {wizardTab === 'core' && (
          <div className="midi-pair-grid">
            {/* Grand Master Slider */}
            <div className={`midi-pair-card ${pairedKeys.master ? 'paired' : ''} ${lastSentKey === 'master' ? 'just-sent' : ''}`}>
              <div style={{ minWidth: 0 }}>
                <div className="midi-pair-title">Grand Master Dimmer (Slider)</div>
                <div className="midi-pair-desc">Controls overall stage brightness from 0% to 100%</div>
              </div>
              <button
                className={`btn btn-sm ${pairedKeys.master ? 'btn-emerald' : 'btn-primary'}`}
                onClick={() => sendLearnCC('master', m.masterCC, 'Grand Master Dimmer')}
              >
                {pairedKeys.master ? <CheckCircle2 size={12} /> : <Send size={11} />}
                {pairedKeys.master ? 'Paired' : 'Pair'}
              </button>
            </div>

            {/* Stage Accents */}
            {ACCENTS.map((acc) => {
              const key = `acc_${acc.index}`;
              const paired = !!pairedKeys[key];
              return (
                <div key={key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div className="midi-pair-title">{acc.name}</div>
                    <div className="midi-pair-desc">{ACCENT_DESCRIPTIONS[acc.index]}</div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(key, m.accents[acc.index], acc.name)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}

            {/* Core Transport & Page Controls */}
            {CORE_PAIR_ITEMS.map((item) => {
              const paired = !!pairedKeys[item.key];
              const note = m[item.field];
              return (
                <div key={item.key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === item.key ? 'just-sent' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div className="midi-pair-title">{item.title}</div>
                    <div className="midi-pair-desc">{item.desc}</div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(item.key, note, item.title)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 4x8 Visual Kohada LX Cue Grid matching the VRChat panel layout! */}
        {wizardTab === 'tiles' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>
              Matches the exact <strong>4 rows × 8 columns</strong> on your Kohada LX panel in VRChat. You only need to pair these 32 slots once—they work automatically across all pages!
            </div>
            {ROW_META.map((rm) => (
              <div key={rm.row} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: rm.color, letterSpacing: 0.7 }}>
                  ROW {rm.row + 1} — {rm.name}
                </div>
                <div className="midi-tile-row-8">
                  {Array.from({ length: 8 }, (_, col) => {
                    const idx = rm.row * 8 + col;
                    const note = m.tiles[idx];
                    const key = `tile_${idx}`;
                    const paired = !!pairedKeys[key];
                    const cueName = page0?.cues?.[idx]?.name || `Slot ${idx + 1}`;
                    return (
                      <button
                        key={key}
                        className={`midi-tile-btn ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}
                        style={{ borderTop: `2px solid ${rm.color}` }}
                        onClick={() => sendLearnPulse(key, note, `Tile ${idx + 1} (${cueName})`)}
                        title={`Click to pair Row ${rm.row + 1} Slot ${col + 1} (${formatMidiNote(note, m.channel)})`}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                          <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-2)' }}>#{idx + 1}</span>
                          {paired && <CheckCircle2 size={11} color="#10b981" />}
                        </div>
                        <div className="midi-tile-name">{cueName}</div>
                        <span style={{ fontSize: 9.5, color: paired ? '#6ee7b7' : 'var(--accent)', fontWeight: 700 }}>
                          {paired ? 'Paired' : 'Click to Pair'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 8 HIT Pads */}
        {wizardTab === 'hits' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>
              Pair the <strong>8 holdable HIT pads</strong> at the bottom of your Kohada LX panel.
            </div>
            <div className="midi-tile-row-8">
              {m.hits.map((note, idx) => {
                const key = `hit_${idx}`;
                const paired = !!pairedKeys[key];
                const hitName = page0?.hits?.[idx]?.name || `HIT ${idx + 1}`;
                return (
                  <button
                    key={key}
                    className={`midi-tile-btn ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}
                    style={{ borderTop: '2px solid #06b6d4' }}
                    onClick={() => sendLearnPulse(key, note, `HIT ${idx + 1} (${hitName})`)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                      <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-2)' }}>HIT {idx + 1}</span>
                      {paired && <CheckCircle2 size={11} color="#10b981" />}
                    </div>
                    <div className="midi-tile-name">{hitName}</div>
                    <span style={{ fontSize: 9.5, color: paired ? '#6ee7b7' : 'var(--accent)', fontWeight: 700 }}>
                      {paired ? 'Paired' : 'Click to Pair'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 12 Color Chips */}
        {wizardTab === 'colors' && (
          <div className="midi-pair-grid">
            {COLOR_CHIPS.map((chip) => {
              const key = `col_${chip.index}`;
              const paired = !!pairedKeys[key];
              return (
                <div key={key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 4,
                        background: chip.hex,
                        border: '1px solid rgba(255,255,255,0.25)',
                        flexShrink: 0,
                      }}
                    />
                    <div>
                      <div className="midi-pair-title">{chip.name}</div>
                      <div className="midi-pair-desc">
                        {chip.index === 11 ? 'Turns off color override (returns to cue’s native colors)' : `Overrides stage color to ${chip.name}`}
                      </div>
                    </div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(key, m.colors[chip.index], `Color: ${chip.name}`)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Fade, Speed & Mutes */}
        {wizardTab === 'fx' && (
          <div className="midi-pair-grid">
            {FADE_PRESETS.map((f) => {
              const key = `fade_${f.index}`;
              const paired = !!pairedKeys[key];
              return (
                <div key={key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}>
                  <div>
                    <div className="midi-pair-title">Fade: {f.name}</div>
                    <div className="midi-pair-desc">Overrides how fast cues crossfade into each other</div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(key, m.fades[f.index], `Fade: ${f.name}`)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}
            {SPEED_PRESETS.map((s) => {
              const key = `spd_${s.index}`;
              const paired = !!pairedKeys[key];
              return (
                <div key={key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}>
                  <div>
                    <div className="midi-pair-title">Effect Speed {s.name}</div>
                    <div className="midi-pair-desc">
                      {s.index === 0 ? 'Half-time slow motion effects' : s.index === 2 ? 'Double-time high-energy effects' : 'Normal 1x effect speed'}
                    </div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(key, m.speeds[s.index], `Speed ${s.name}`)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}
            {GROUP_MUTES.map((g) => {
              const key = `mute_${g.index}`;
              const paired = !!pairedKeys[key];
              return (
                <div key={key} className={`midi-pair-card ${paired ? 'paired' : ''} ${lastSentKey === key ? 'just-sent' : ''}`}>
                  <div>
                    <div className="midi-pair-title">{g.name}</div>
                    <div className="midi-pair-desc">Mutes or unmutes Fixture Group {g.index + 1} (toggle)</div>
                  </div>
                  <button
                    className={`btn btn-sm ${paired ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => sendLearnPulse(key, m.mutes[g.index], g.name)}
                  >
                    {paired ? <CheckCircle2 size={12} /> : <Send size={11} />}
                    {paired ? 'Paired' : 'Pair'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Collapsible Technical MIDI Log */}
        {showTechLog && (
          <div className="midi-header-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Radio size={13} color="var(--accent)" />
                Outgoing MIDI Monitor (Channel {m.channel + 1})
              </span>
              <button className="btn btn-sm" onClick={onClearLogs}>
                Clear
              </button>
            </div>
            <div className="log-list" style={{ maxHeight: 160 }}>
              {midiLogs.length === 0 ? (
                <div style={{ color: 'var(--text-2)', padding: 8 }}>No MIDI signals sent yet.</div>
              ) : (
                midiLogs.map((l, i) => (
                  <div key={l.ts + '_' + i} style={{ display: 'flex', gap: 8 }}>
                    <span style={{ color: l.sent ? '#10b981' : '#f59e0b' }}>{l.sent ? 'SENT' : 'DRY'}</span>
                    <span style={{ color: 'var(--accent)' }}>{l.detail}</span>
                    <span style={{ color: 'var(--text-1)' }}>{l.label}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
