import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { History } from 'lucide-react';
import { toast } from 'sonner';
import { changes, restoredCopy, sameContent } from '../lib/showVersions.mjs';

const api = window.kohadaAPI;
const report = (error) => toast.error('Show history: ' + error.message);

export default function ShowHistory({ show, savedShows, onRestore }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [name, setName] = useState('');
  const [version, setVersion] = useState(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const pending = useRef(null);
  const source = savedShows.find((entry) => entry.id === show.id);

  useEffect(() => {
    if (!api) return;
    if (pending.current && pending.current.show.id !== show.id) {
      const prior = pending.current;
      if (!sameContent(prior.show, prior.source)) api.saveVersion(prior.show).catch(report);
    }
    pending.current = null;
    if (!show.items.length || show === source) return;
    pending.current = { show, source };
    const timer = setTimeout(() => {
      pending.current = null;
      if (!sameContent(show, source)) api.saveVersion(show).catch(report);
    }, 1500);
    return () => clearTimeout(timer);
  }, [show.id, show.title, show.items, source]);

  useEffect(() => {
    if (!open) return;
    dialog.current.showModal();
    return () => dialog.current?.close();
  }, [open]);

  if (!api) return null;

  async function run(action) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  async function load(key) {
    const list = await api.listVersions();
    setRows(list);
    const selection = key || list.find((entry) => entry.id === show.id)?.key || list[0]?.key;
    setVersion(selection ? { key: selection, ...await api.readVersion(selection) } : null);
  }

  async function restore() {
    if (show.items.length) await api.saveVersion(show, 'Before restore');
    const copy = restoredCopy(version.show);
    await api.saveVersion(copy);
    // Closed first: with unsaved changes the app asks what to do with them, and that question would
    // be unreachable behind this dialog.
    setOpen(false);
    await onRestore(copy);
  }

  const baseline = open && version && (version.show.id === show.id ? show :
    savedShows.find((entry) => entry.id === version.show.id));
  const diff = baseline ? changes(baseline, version.show) : [];

  return (
    <>
      <button className="rail-btn" title="Show history and recovery" aria-label="Show history and recovery"
        disabled={busy} onClick={() => run(async () => {
          await load();
          setName('');
          setOpen(true);
        })}>
        <History size={16} />
      </button>
      {open && createPortal(
        <dialog ref={dialog} aria-label="Show history and recovery"
          className="m-auto w-[640px] max-w-[92vw] max-h-[86vh] overflow-auto rounded-lg border border-[var(--border-hi)] bg-[var(--bg-1)] text-[var(--text-0)] p-5 backdrop:bg-black/70"
          onKeyDown={(event) => event.stopPropagation()}
          onCancel={(event) => busy ? event.preventDefault() : setOpen(false)}>
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Show history and recovery</h2>
            <button className="btn" disabled={busy} onClick={() => setOpen(false)}>Close</button>
          </div>
          <p className="my-3 text-[var(--text-1)]">
            Keeps the last 10 autosaves per show and all named checkpoints on this computer.
            Audio stays at its original path.
          </p>
          <form className="flex gap-2 mb-5" onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              await load(await api.saveVersion(show, name.trim()));
              setName('');
            });
          }}>
            <input aria-label="Checkpoint name" className="flex-1 bg-[var(--bg-2)] rounded px-3"
              placeholder={'Checkpoint for ' + show.title} maxLength={80}
              value={name} onChange={(event) => setName(event.target.value)} />
            <button className="btn" disabled={busy || !name.trim() || !show.items.length}>Save checkpoint</button>
          </form>
          {version ? (
            <>
              <label htmlFor="history-entry">Versions across all shows</label>
              <select id="history-entry" disabled={busy} value={version.key}
                className="w-full rounded p-2 mt-2 bg-[var(--bg-2)]"
                onChange={(event) => {
                  const key = event.target.value;
                  run(async () => setVersion({ key, ...await api.readVersion(key) }));
                }}>
                {rows.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.title} / {entry.name || 'Autosave'} / {new Date(entry.time).toLocaleString()}
                  </option>
                ))}
              </select>
              <div className="my-4 rounded bg-[var(--bg-0)] p-3 max-h-52 overflow-auto">
                <strong>{version.show.title} · {version.show.items.length} items</strong>
                {baseline ? (
                  <>
                    <p className="my-2 text-[var(--text-1)]">
                      Compared with {baseline === show ? 'the editor' : 'the saved show'}
                    </p>
                    {diff.length ? diff.map((line, index) => <div key={index}>{line}</div>) : 'No content changes'}
                  </>
                ) : version.show.items.map((item) => <div key={item.id}>{item.title || item.kind}</div>)}
              </div>
              <p className="mb-3 text-[var(--text-1)]">
                Restore opens a separate copy and checkpoints your current work. Save the copy to add it to the launcher.
              </p>
              <button className="btn btn-primary" disabled={busy} onClick={() => run(restore)}>Restore as copy</button>
            </>
          ) : <p>No versions yet. Edits autosave after 1.5 seconds of inactivity.</p>}
        </dialog>, document.body)}
    </>
  );
}
