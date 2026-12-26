import React, { useEffect, useState } from 'react';
import { Dialog } from './ui/dialog';
import { validateShow } from '../lib/showValidator';
import { inspectShow } from '../lib/showReadiness.mjs';

function clock(sec) {
  return Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
}

export default function ShowReadiness({ show, asset, midiReady, onClose, onOpen, onRehearse }) {
  const [report, setReport] = useState(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [run, setRun] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const context = new AudioContext();
    const readDuration = async (path) => {
      const bytes = await window.kohadaAPI.readAudioFile(path);
      controller.signal.throwIfAborted();
      return (await context.decodeAudioData(bytes)).duration;
    };
    setProgress(0);
    setReport(null);
    setError('');
    inspectShow(show.items, asset, readDuration, validateShow, controller.signal, setProgress)
      .then((result) => { if (!controller.signal.aborted) setReport(result); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => context.close());
    return () => controller.abort();
  }, [show, asset, run]);

  const unavailable = report?.rows.some(({ item, playable }) => item.kind === 'song' && !playable);
  const blockers = report?.rows.flatMap((row) => row.issues).filter((issue) => issue.severity === 'error').length;
  return (
    <Dialog open onClose={onClose} className="w-[680px]">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-base">Show preflight · {show.title}</h2>
        <button className="btn" onClick={onClose}>Close</button>
      </div>
      <div className="flex gap-3 flex-wrap text-sm">
        <span className={midiReady ? 'text-emerald-400' : 'text-red-400'}>{midiReady ? 'MIDI connected' : 'No MIDI output connected'}</span>
        {asset?.sourcePath ? <span>{asset.showName}</span> : <span className="text-amber-400">Load a Kohada asset to verify the grid</span>}
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p role="status">Checking audio and lights · {progress} of {show.items.length}</p>}
      {report && <>
        <div className="flex items-center gap-3 text-sm">
          <strong>{unavailable ? 'Partial runtime' : 'Runtime'} {clock(report.seconds)}</strong>
          {report.holds > 0 && <span>+ {report.holds} manual GO waits</span>}
          <span className={blockers ? 'text-red-400' : ''}>{blockers} item errors</span>
        </div>
        {!report.rows.some(({ item }) => item.kind === 'song') && <p className="text-red-400">No songs in this show</p>}
        {report.rows.map(({ item, issues, duration }) => (
          <section key={item.id} className="rounded-md border border-slate-700 p-3">
            <div className="flex items-center justify-between gap-2">
              <strong>{item.title}</strong>
              <span>{item.kind === 'break' && item.lightingMode} {item.waitForGo ? 'Manual GO' : clock(duration)}</span>
              <button className="btn btn-sm" onClick={() => onOpen(show, item)}>Edit</button>
            </div>
            {issues.map((issue, index) => (
              <button key={index} title={issue.detail} className="block text-left mt-2 text-sm hover:underline"
                style={{ color: issue.severity === 'error' ? '#fca5a5' : issue.severity === 'warning' ? '#fcd34d' : '#94a3b8' }}
                onClick={() => onOpen(show, item, issue.time)}>
                {issue.severity.toUpperCase()} · {Number.isFinite(issue.time) && clock(issue.time) + ' · '}{issue.title}
              </button>
            ))}
          </section>
        ))}
        {report.pairs.length > 0 && <>
          <h3 className="font-semibold">Rehearse transitions</h3>
          <p>Plays the last and first 10 seconds with all intervening breaks. Sends live MIDI when connected.</p>
          {report.pairs.map(({ from, to }) => (
            <button className="btn" key={from.id}
              disabled={report.rows.some((row) => (row.item === from || row.item === to) && !row.playable)}
              onClick={() => onRehearse(show, from, to)}>
              Rehearse {from.title} → {to.title}
            </button>
          ))}
        </>}
      </>}
      {(report || error) && <button className="btn" onClick={() => setRun(run + 1)}>Check again</button>}
    </Dialog>
  );
}
