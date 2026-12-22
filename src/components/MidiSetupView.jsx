import React, { useState } from 'react';
import { Radio, RefreshCw, Zap, CheckCircle2, Info, Copy } from 'lucide-react';
import {
  COLOR_CHIPS,
  ACCENTS,
  FADE_PRESETS,
  SPEED_PRESETS,
  GROUP_MUTES,
  formatMidiNote,
  midiEngine,
} from '../lib/kohadaMidi';

export default function MidiSetupView({
  midiOutputs,
  selectedPortId,
  onSelectPort,
  onRefreshPorts,
  midiLogs,
  onClearLogs,
  sendGoAfterTile,
  onToggleSendGo,
  onToast,
}) {
  const [wizardTab, setWizardTab] = useState('core'); // core | tiles | hits | colors | fx
  const [firedKeys, setFiredKeys] = useState({});
  const m = midiEngine.midiMap;

  const selectedPort = midiOutputs.find((p) => p.id === selectedPortId);
  const vrcFlag = `--midi=${selectedPort?.name || 'KohadaLX'}`;

  const sendLearnPulse = (key, note, label) => {
    midiEngine.sendNotePulse(note, `LEARN: ${label}`, 60);
    setFiredKeys((prev) => ({ ...prev, [key]: true }));
  };

  const sendLearnCC = (key, cc, label) => {
    midiEngine.sendCC(cc, 96, `LEARN: ${label}`);
    setTimeout(() => midiEngine.sendCC(cc, 102, `LEARN: ${label}`), 40);
    setFiredKeys((prev) => ({ ...prev, [key]: true }));
  };

  const copyFlag = () => {
    navigator.clipboard?.writeText(vrcFlag);
    onToast?.(`Copied: ${vrcFlag}`);
  };

  return (
    <div className="midi-view">
      {/* Left: MIDI Learn Wizard for Kohada LX */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ fontSize: 16, fontWeight: 800 }}>Kohada LX MIDI Learn Wizard</h2>
            <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
              In VRChat, open the Kohada LX Cue Panel → click <strong>MIDI LEARN</strong> → click a
              button on the VRChat panel → then click the matching button below to bind it!
            </p>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 8px',
              borderRadius: 6,
              background: 'rgba(16,185,129,0.14)',
              color: '#34d399',
            }}
          >
            Channel {m.channel + 1}
          </span>
        </div>

        <div className="nav-tabs" style={{ alignSelf: 'flex-start' }}>
          {[
            ['core', 'Transport & Accents'],
            ['tiles', '32 Cue Tiles'],
            ['hits', '8 HIT Pads'],
            ['colors', '12 Color Chips'],
            ['fx', 'Fade / Speed / Mutes'],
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

        <div className="wizard-grid" style={{ flex: 1 }}>
          {wizardTab === 'core' && (
            <>
              {[
                ['pagePrev', m.pagePrev, 'PAGE PREV'],
                ['pageNext', m.pageNext, 'PAGE NEXT'],
                ['go', m.go, 'GO'],
                ['direct', m.direct, 'DIRECT MODE'],
                ['release', m.releaseAll, 'RELEASE ALL'],
                ['tap', m.tap, 'BPM TAP'],
                ['sync', m.sync, 'BAR SYNC'],
                ['clear', m.clearQueue, 'CLEAR QUEUE'],
                ...ACCENTS.map((a) => [`acc_${a.index}`, m.accents[a.index], a.name]),
              ].map(([key, note, label]) => (
                <button
                  key={key}
                  className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                  onClick={() => sendLearnPulse(key, note, label)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, fontSize: 12 }}>{label}</span>
                    {firedKeys[key] && <CheckCircle2 size={13} color="#10b981" />}
                  </div>
                  <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{formatMidiNote(note, m.channel)}</span>
                </button>
              ))}
              <button
                className={`wizard-btn ${firedKeys.master ? 'fired' : ''}`}
                onClick={() => sendLearnCC('master', m.masterCC, 'GRAND MASTER')}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 700, fontSize: 12 }}>GRAND MASTER</span>
                  {firedKeys.master && <CheckCircle2 size={13} color="#10b981" />}
                </div>
                <span style={{ fontSize: 10.5, color: '#38bdf8' }}>CC {m.masterCC} (Fader)</span>
              </button>
            </>
          )}

          {wizardTab === 'tiles' &&
            m.tiles.map((note, idx) => {
              const rowName = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'][Math.floor(idx / 8)];
              const key = `tile_${idx}`;
              return (
                <button
                  key={key}
                  className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                  onClick={() => sendLearnPulse(key, note, `Tile ${idx + 1}`)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, fontSize: 12 }}>
                      Tile #{idx + 1} ({rowName[0]}{(idx % 8) + 1})
                    </span>
                    {firedKeys[key] && <CheckCircle2 size={13} color="#10b981" />}
                  </div>
                  <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{formatMidiNote(note, m.channel)}</span>
                </button>
              );
            })}

          {wizardTab === 'hits' &&
            m.hits.map((note, idx) => {
              const key = `hit_${idx}`;
              return (
                <button
                  key={key}
                  className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                  onClick={() => sendLearnPulse(key, note, `HIT ${idx + 1}`)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, fontSize: 12 }}>HIT Pad {idx + 1}</span>
                    {firedKeys[key] && <CheckCircle2 size={13} color="#10b981" />}
                  </div>
                  <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{formatMidiNote(note, m.channel)}</span>
                </button>
              );
            })}

          {wizardTab === 'colors' &&
            COLOR_CHIPS.map((chip) => {
              const note = m.colors[chip.index];
              const key = `col_${chip.index}`;
              return (
                <button
                  key={key}
                  className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                  onClick={() => sendLearnPulse(key, note, chip.name)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="color-swatch" style={{ background: chip.hex }} />
                    <span style={{ fontWeight: 700, fontSize: 12 }}>{chip.name}</span>
                  </div>
                  <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{formatMidiNote(note, m.channel)}</span>
                </button>
              );
            })}

          {wizardTab === 'fx' && (
            <>
              {FADE_PRESETS.map((f) => {
                const key = `fade_${f.index}`;
                return (
                  <button
                    key={key}
                    className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                    onClick={() => sendLearnPulse(key, m.fades[f.index], f.name)}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12 }}>Fade: {f.name}</span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      {formatMidiNote(m.fades[f.index], m.channel)}
                    </span>
                  </button>
                );
              })}
              {SPEED_PRESETS.map((s) => {
                const key = `spd_${s.index}`;
                return (
                  <button
                    key={key}
                    className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                    onClick={() => sendLearnPulse(key, m.speeds[s.index], `Speed ${s.name}`)}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12 }}>Speed {s.name}</span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      {formatMidiNote(m.speeds[s.index], m.channel)}
                    </span>
                  </button>
                );
              })}
              {GROUP_MUTES.map((g) => {
                const key = `mute_${g.index}`;
                return (
                  <button
                    key={key}
                    className={`wizard-btn ${firedKeys[key] ? 'fired' : ''}`}
                    onClick={() => sendLearnPulse(key, m.mutes[g.index], g.name)}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12 }}>{g.name}</span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      {formatMidiNote(m.mutes[g.index], m.channel)}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </div>

      {/* Right: Connection Settings + VRChat Launch Guide + Live Log */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: 15, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Radio size={16} color="#38bdf8" />
            Windows MIDI Connection
          </h2>
          <button className="btn btn-sm" onClick={onRefreshPorts}>
            <RefreshCw size={12} />
            Rescan
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600 }}>MIDI Output Port</label>
          <select
            className="select"
            style={{ width: '100%', padding: '8px 10px' }}
            value={selectedPortId || ''}
            onChange={(e) => onSelectPort(e.target.value)}
          >
            <option value="">— Select Windows MIDI Output —</option>
            {midiOutputs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.isLoopMidi ? '(Virtual / Recommended)' : ''}
              </option>
            ))}
          </select>
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            color: '#cbd5e1',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={sendGoAfterTile}
            onChange={(e) => onToggleSendGo(e.target.checked)}
          />
          Auto-send <strong>GO</strong> after each Cue Tile (uncheck if Kohada LX DIRECT mode is ON)
        </label>

        <div
          style={{
            background: '#0b0e14',
            border: '1px solid #273043',
            borderRadius: 8,
            padding: 12,
            fontSize: 12,
            color: '#cbd5e1',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: '#7dd3fc' }}>
            <Info size={14} />
            VRChat + loopMIDI Setup (Windows)
          </div>
          <ol style={{ paddingLeft: 18, lineHeight: 1.55, color: '#94a3b8' }}>
            <li>
              Install & run <strong>loopMIDI</strong> on Windows and create a port named{' '}
              <code>KohadaLX</code>.
            </li>
            <li>Select that port in the dropdown above.</li>
            <li>Add this Steam launch option to VRChat before starting VRChat:</li>
          </ol>
          <div style={{ display: 'flex', gap: 6 }}>
            <code
              style={{
                flex: 1,
                background: '#11151e',
                border: '1px solid #273043',
                padding: '6px 10px',
                borderRadius: 6,
                color: '#38bdf8',
                fontSize: 12,
              }}
            >
              {vrcFlag}
            </code>
            <button className="btn btn-sm" onClick={copyFlag}>
              <Copy size={12} />
              Copy
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Zap size={13} color="#10b981" />
            Live MIDI Output Monitor
          </span>
          <button className="btn btn-sm" onClick={onClearLogs}>
            Clear
          </button>
        </div>

        <div className="log-list">
          {midiLogs.length === 0 ? (
            <div style={{ color: '#475569', padding: 8 }}>
              Click any cue or wizard button to see outgoing MIDI messages...
            </div>
          ) : (
            midiLogs.map((entry, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, color: entry.sent ? '#cbd5e1' : '#f59e0b' }}>
                <span style={{ color: '#475569' }}>
                  {new Date(entry.ts).toLocaleTimeString([], { hour12: false })}
                </span>
                <span style={{ color: '#38bdf8', minWidth: 58 }}>{entry.type}</span>
                <span style={{ color: '#a5b4fc', minWidth: 74 }}>{entry.detail}</span>
                <span style={{ color: '#94a3b8' }}>{entry.label}</span>
                {!entry.sent && <span style={{ color: '#f59e0b' }}>(no port)</span>}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
