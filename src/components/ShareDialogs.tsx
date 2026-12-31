import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, FileAudio, FolderPlus, FolderSearch, ListPlus, Send, XCircle } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { formatBytes } from '../lib/projectSession';
import type { MissingAudio, ShareEstimate, ShareInfo, SongAction, SongPlan } from '../types/kohada';

const box: React.CSSProperties = {
  padding: '8px 10px',
  borderRadius: 6,
  background: 'var(--bg-0)',
  border: '1px solid var(--border)',
  fontSize: 12,
};
const scroll: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '44vh', overflowY: 'auto' };
const muted: React.CSSProperties = { color: 'var(--text-1)', fontSize: 11.5 };
const field: React.CSSProperties = {
  width: '100%', padding: '5px 8px', borderRadius: 5, fontSize: 12,
  background: 'var(--bg-0)', border: '1px solid var(--border)', color: 'var(--text-0)',
};

function Frame({ testId, icon, title, width = 'w-[560px]', onClose, children }: {
  testId: string;
  icon: React.ReactNode;
  title: string;
  width?: string;
  onClose?: () => void;
  children: React.ReactNode;
}) {
  return createPortal(
    <Dialog open onClose={onClose} className={width}>
      {/* Typing here must not reach the timeline's keyboard shortcuts. */}
      <div
        data-testid={testId}
        role="dialog"
        aria-label={title}
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose?.();
        }}
      >
        <h3 className="flex items-center gap-2 text-[15px] font-bold">
          {icon}
          {title}
        </h3>
        {children}
      </div>
    </Dialog>,
    document.body
  );
}

const Footer = ({ children }: { children: React.ReactNode }) => (
  <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">{children}</div>
);

// ---- Sending ------------------------------------------------------------------

export interface SendOptions {
  includeAudio: boolean;
  from: string;
  note: string;
}

export function SendDialog({ kind, title, estimate, initialFrom, busy, onSend, onClose }: {
  kind: 'project' | 'song';
  title: string;
  estimate: ShareEstimate | null;
  initialFrom: string;
  busy: boolean;
  onSend: (options: SendOptions) => void;
  onClose: () => void;
}) {
  const [includeAudio, setIncludeAudio] = useState(true);
  const [from, setFrom] = useState(initialFrom);
  const [note, setNote] = useState('');
  const size = estimate ? formatBytes(estimate.audioBytes) : '…';
  return (
    <Frame testId="send-dialog" icon={<Send size={16} color="var(--accent)" />} width="w-[500px]"
      title={kind === 'song' ? `Send the song "${title}"` : `Send the whole project "${title}"`} onClose={busy ? undefined : onClose}>
      <p style={muted}>
        {kind === 'song'
          ? 'Makes one .ksong file. Send it by chat or email; the other person opens it in their copy of Kohada Show Studio, edits the song and sends you a file back.'
          : `Makes one .kproject file with all ${estimate?.songs ?? ''} songs, breaks and cues. The other person opens it in their copy of Kohada Show Studio and carries on from here.`}
        {' '}It contains what is on screen now, saved or not, and the light palette with its previews.
      </p>
      <label style={{ ...box, display: 'flex', gap: 8, cursor: 'pointer' }}>
        <input type="radio" name="share-audio" checked={includeAudio} onChange={() => setIncludeAudio(true)} data-testid="send-with-audio" />
        <span><b>With audio</b> ({size})<br />
          <span style={muted}>Ready to play. Only send music you are allowed to share.</span></span>
      </label>
      <label style={{ ...box, display: 'flex', gap: 8, cursor: 'pointer' }}>
        <input type="radio" name="share-audio" checked={!includeAudio} onChange={() => setIncludeAudio(false)} data-testid="send-without-audio" />
        <span><b>Without audio</b> (small file)<br />
          <span style={muted}>They need their own copy of {kind === 'song' ? 'the song' : 'the songs'}; the app checks that it is the same file.</span></span>
      </label>
      {includeAudio && (estimate?.audioBytes ?? 0) > 10 * 1024 * 1024 && (
        <p style={muted}>
          Chat apps often limit attachments to 10 to 25 MB. If this one is refused, use a file-sharing link or send it without audio.
        </p>
      )}
      {!!estimate?.missing.length && (
        <div style={{ ...box, borderColor: 'rgba(245,158,11,0.5)' }} data-testid="send-missing">
          <AlertTriangle size={13} color="#f59e0b" style={{ display: 'inline', marginRight: 6 }} />
          Audio not found on this computer, so it cannot be included: {estimate.missing.join(', ')}
        </div>
      )}
      <label style={muted}>Your name (so they know who it is from)
        <input style={field} value={from} maxLength={80} data-testid="send-from" onChange={(event) => setFrom(event.target.value)} /></label>
      <label style={muted}>Message (optional)
        <input style={field} value={note} maxLength={500} data-testid="send-note"
          placeholder={kind === 'song' ? 'e.g. please redo the last chorus' : ''} onChange={(event) => setNote(event.target.value)} /></label>
      <Footer>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" data-testid="send-confirm" disabled={busy || !estimate} onClick={() => onSend({ includeAudio, from: from.trim(), note: note.trim() })}>
          <Send size={13} />
          {busy ? 'Saving…' : 'Save File…'}
        </Button>
      </Footer>
    </Frame>
  );
}

// ---- Receiving -----------------------------------------------------------------

const STATE_TEXT: Record<SongPlan['state'], { text: string; color: string }> = {
  new: { text: 'Not in this show yet', color: '#38bdf8' },
  similar: { text: 'Looks like a song you have, made separately', color: '#f59e0b' },
  same: { text: 'Identical to yours', color: '#94a3b8' },
  unchanged: { text: 'Not edited by them; your version is newer', color: '#94a3b8' },
  clean: { text: 'Edited by them, not by you', color: '#10b981' },
  conflict: { text: 'You may both have edited this', color: '#f59e0b' },
};

function Lines({ heading, lines }: { heading: string; lines: string[] }) {
  return (
    <div style={{ marginTop: 5 }}>
      <div style={{ ...muted, fontWeight: 700 }}>{heading}</div>
      {lines.length ? lines.map((line) => <div key={line}>{line}</div>) : <div style={muted}>Nothing</div>}
    </div>
  );
}

function SongRow({ plan, action, busy, onAction }: {
  plan: SongPlan;
  action: SongAction;
  busy: boolean;
  onAction: (action: SongAction) => void;
}) {
  const state = STATE_TEXT[plan.state];
  const choices: Array<[SongAction, string]> = [
    ...(plan.match && plan.state !== 'same' ? [['replace', plan.match.title === plan.title ? 'Replace mine' : `Replace "${plan.match.title}"`] as [SongAction, string]] : []),
    ...(plan.state !== 'same' ? [['add', plan.match ? 'Keep both' : 'Add to the show'] as [SongAction, string]] : []),
    ['skip', plan.state === 'same' ? 'Nothing to do' : 'Leave out'],
  ];
  const audioNote =
    plan.audio === 'not-included'
      ? action === 'replace'
        ? 'Their audio file differs from yours and was not sent: yours stays, and the cues are flagged for review.'
        : 'The audio was not sent: you will be asked to find it afterwards.'
      : plan.audio === 'included' && plan.match
        ? 'Their audio file is copied into your project; your file is kept too.'
        : '';
  return (
    <div style={box} data-testid="import-song" data-song={plan.songId} data-state={plan.state} data-action={action}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <b style={{ overflowWrap: 'anywhere' }}>{plan.title}</b>
        <span style={{ color: state.color, fontSize: 11.5, textAlign: 'right' }}>{state.text}</span>
      </div>
      {plan.state === 'conflict' && plan.theirChanges && plan.yourChanges ? (
        <>
          <Lines heading="They changed" lines={plan.theirChanges} />
          <Lines heading="Your version differs from the one they started with" lines={plan.yourChanges} />
          {action === 'replace' && <div style={{ color: '#fda4af', marginTop: 5 }}>Replacing takes your changes above out of the show (a checkpoint is kept).</div>}
        </>
      ) : plan.match && plan.state !== 'same' && plan.state !== 'unchanged' ? (
        <>
          {plan.state === 'conflict' && <div style={{ ...muted, marginTop: 4 }}>The app cannot tell whether you changed yours after this file was made.</div>}
          <Lines heading={`Compared with your ${plan.match.title === plan.title ? 'version' : `"${plan.match.title}"`}`} lines={plan.replaceChanges} />
        </>
      ) : plan.state === 'new' ? <div style={muted}>{plan.events} lighting events</div> : null}
      {audioNote && action !== 'skip' && <div style={{ ...muted, marginTop: 5 }}>{audioNote}</div>}
      {choices.length > 1 && (
        <div role="group" aria-label={`What to do with ${plan.title}`} style={{ display: 'flex', gap: 6, marginTop: 7, flexWrap: 'wrap' }}>
          {choices.map(([value, label]) => (
            <Button key={value} size="sm" aria-pressed={action === value} disabled={busy} data-testid={`import-${value}`}
              variant={action === value ? 'primary' : 'default'} onClick={() => onAction(value)}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export type ReceiveMode = 'project' | 'songs';

export function ReceiveDialog({ info, plans, palette, showTitle, hasProject, originHint, initialMode, busy, onOpenOrigin, onSaveProject, onCreate, onImport, onClose }: {
  info: ShareInfo;
  /** null when no show is open to bring songs into. */
  plans: SongPlan[] | null;
  /** Cues that are another look in the palette loaded here. */
  palette: string[];
  showTitle: string;
  hasProject: boolean;
  /** Title of the saved show these songs came from, when that is not the open one. */
  originHint: string | null;
  initialMode: ReceiveMode;
  busy: boolean;
  onOpenOrigin: () => void;
  onSaveProject: () => void;
  onCreate: () => void;
  onImport: (choices: Array<{ songId: string; action: SongAction; targetId: string | null }>) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<ReceiveMode>(initialMode);
  const [actions, setActions] = useState<Record<string, SongAction>>({});
  useEffect(() => {
    setActions(Object.fromEntries((plans ?? []).map((plan) => [plan.songId, plan.action])));
  }, [plans]);
  const chosen = (plans ?? []).filter((plan) => (actions[plan.songId] ?? plan.action) !== 'skip');
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const withoutAudio = info.songs.filter((song) => !song.audioIncluded).length;
  return (
    <Frame testId="receive-dialog" icon={<ListPlus size={16} color="var(--accent)" />} width="w-[620px]"
      title={`${info.kind === 'song' ? 'Shared song' : 'Shared project'}: ${info.title}`} onClose={busy ? undefined : onClose}>
      <div style={box} data-testid="receive-info">
        <div>
          {info.from ? <>From <b>{info.from}</b></> : 'Sender did not give a name'}
          {info.createdAt > 0 && ` · ${new Date(info.createdAt).toLocaleString()}`}
          {info.origin.title && ` · from the show "${info.origin.title}"`}
        </div>
        <div style={muted}>
          {count(info.songs.length, 'song')}{info.breaks > 0 && `, ${count(info.breaks, 'break')}`} ·{' '}
          {withoutAudio === 0 ? `audio included (${formatBytes(info.audioBytes)})` : `${withoutAudio} without audio`}
        </div>
        {info.note && <div style={{ marginTop: 4, overflowWrap: 'anywhere' }}>"{info.note}"</div>}
      </div>
      {originHint && (
        <div style={{ ...box, borderColor: 'rgba(56,189,248,0.5)' }} data-testid="origin-hint">
          This came from your show "{originHint}", which is not the one open now.{' '}
          <Button size="sm" onClick={onOpenOrigin} disabled={busy} data-testid="open-origin">Open "{originHint}" and import there</Button>
        </div>
      )}
      {plans && <div role="tablist" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <Button role="tab" aria-selected={mode === 'songs'} variant={mode === 'songs' ? 'primary' : 'default'} disabled={busy}
            data-testid="mode-songs" onClick={() => setMode('songs')}>
            <ListPlus size={13} /> <span className="truncate">Bring into "{showTitle}"</span>
          </Button>
        <Button role="tab" aria-selected={mode === 'project'} variant={mode === 'project' ? 'primary' : 'default'} disabled={busy}
          data-testid="mode-project" onClick={() => setMode('project')}>
          <FolderPlus size={13} /> Open as its own project
        </Button>
      </div>}
      {mode === 'project' ? (
        <p style={muted}>
          Creates a new project folder with everything in this file. Your own shows are not touched. When you are done,
          use File → Send to give your version back.
        </p>
      ) : (
        <>
          <div style={scroll}>
            {(plans ?? []).map((plan) => (
              <SongRow key={plan.songId} plan={plan} busy={busy} action={actions[plan.songId] ?? plan.action}
                onAction={(action) => setActions((prev) => ({ ...prev, [plan.songId]: action }))} />
            ))}
          </div>
          {palette.length > 0 && (
            <div style={{ ...box, borderColor: 'rgba(245,158,11,0.5)' }} data-testid="palette-warning">
              <AlertTriangle size={13} color="#f59e0b" style={{ display: 'inline', marginRight: 6 }} />
              Made with a different light palette. {count(palette.length, 'look')} will differ in yours: {palette.slice(0, 4).join('; ')}
              {palette.length > 4 && '; …'}
            </div>
          )}
          <p style={muted}>
            Only songs are brought in; your run order, breaks and other songs stay as they are. A checkpoint of your show is
            kept in Show history first, and Ctrl+Z undoes the import. Nothing is saved until you press Save.
          </p>
        </>
      )}
      <Footer>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        {mode === 'project' ? (
          <Button variant="primary" data-testid="receive-create" disabled={busy} onClick={onCreate}>
            <FolderPlus size={13} /> {busy ? 'Working…' : 'Choose Where to Put It…'}
          </Button>
        ) : hasProject ? (
          <Button variant="primary" data-testid="receive-import" disabled={busy || !chosen.length}
            onClick={() => onImport(chosen.map((plan) => ({
              songId: plan.songId, action: actions[plan.songId] ?? plan.action, targetId: plan.match?.id ?? null,
            })))}>
            <ListPlus size={13} /> {busy ? 'Working…' : chosen.length ? `Import ${count(chosen.length, 'song')}` : 'Nothing selected'}
          </Button>
        ) : (
          <Button variant="primary" data-testid="receive-save-first" disabled={busy} onClick={onSaveProject}>
            Save This Show to a Folder First…
          </Button>
        )}
      </Footer>
    </Frame>
  );
}

// ---- Missing audio ----------------------------------------------------------------

export function MissingAudioDialog({ missing, busy, onSearch, onPick, onClose }: {
  missing: MissingAudio[];
  busy: boolean;
  onSearch: () => void;
  onPick: (songId: string) => void;
  onClose: () => void;
}) {
  return (
    <Frame testId="missing-audio-dialog" title="Find missing audio" onClose={busy ? undefined : onClose}
      icon={missing.length ? <FileAudio size={16} color="#f59e0b" /> : <CheckCircle2 size={16} color="#10b981" />}>
      {missing.length ? (
        <p style={muted}>
          {missing.length === 1 ? 'This song has' : `These ${missing.length} songs have`} no audio on this computer. Pick the
          folder that holds your copies: files are recognised by content, even when they are named differently.
        </p>
      ) : <p style={muted}>Every song of this show has its audio.</p>}
      <div style={scroll}>
        {missing.map((song) => (
          <div key={song.songId} style={{ ...box, display: 'flex', alignItems: 'center', gap: 8 }} data-testid="missing-audio" data-song={song.songId}>
            <XCircle size={13} color="#f43f5e" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}><b>{song.title}</b><br />
              <span style={muted}>{song.name || 'file name unknown'}</span></span>
            <Button size="sm" disabled={busy} data-testid="missing-pick" onClick={() => onPick(song.songId)}>Choose File…</Button>
          </div>
        ))}
      </div>
      <Footer>
        <Button onClick={onClose} disabled={busy} data-testid="missing-close">{missing.length ? 'Later' : 'Close'}</Button>
        {missing.length > 0 && (
          <Button variant="primary" disabled={busy} data-testid="missing-search" onClick={onSearch}>
            <FolderSearch size={13} /> {busy ? 'Searching…' : 'Search a Folder…'}
          </Button>
        )}
      </Footer>
    </Frame>
  );
}
