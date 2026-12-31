// What an exported MIDI file does outside a section. The export is not a list of independent events: it
// switches page and fade shortly before the cue or HIT that needs it, so one event can change what
// another one does. This reads the file back, instead of trusting that nothing leaks.

import type { ShowItem, TimelineEvent } from '../../types/kohada';
import { createDefaultMidiMap } from '../kohadaMidi';
import { buildMidiFileBytes } from '../midiExporter';

const PPQ = 480;

/**
 * The messages outside `range`, in order. Page and fade switches are not listed themselves: each cue
 * has the page and fade it is played with, and each HIT its page. Where a switch is sent does not
 * matter, only what it does.
 */
export function exportedOutside(song: ShowItem, events: TimelineEvent[], range: { start: number; end: number }): string[] {
  const bytes = buildMidiFileBytes({ bpm: song.bpm, title: '', sections: [], events });
  const map = createDefaultMidiMap();
  const tickOf = (sec: number) => Math.round((sec * Math.max(40, Math.min(300, song.bpm || 128)) * PPQ) / 60);
  const [from, to] = [tickOf(range.start), tickOf(range.end)];
  const out: string[] = [];
  let i = 22; // after the header chunk and the track's own header
  let tick = 0;
  let page = 0;
  let fade = 3;
  const varLen = () => {
    let value = 0;
    do value = value * 128 + (bytes[i] & 0x7f);
    while (bytes[i++] & 0x80);
    return value;
  };
  while (i < bytes.length) {
    tick += varLen();
    const status = bytes[i++];
    if (status === 0xff) {
      i += 1;
      const length = varLen();
      i += length;
      continue;
    }
    const [note, value] = [bytes[i], bytes[i + 1]];
    i += 2;
    const kind = status & 0xf0;
    const on = kind === 0x90;
    let played = '';
    if (kind !== 0xb0) {
      const fadeIndex = map.fades.indexOf(note);
      if (note === map.pageNext || note === map.pagePrev || fadeIndex >= 0) {
        if (on && fadeIndex >= 0) fade = fadeIndex;
        else if (on) page = Math.max(0, page + (note === map.pageNext ? 1 : -1));
        continue;
      }
      if (on && note === map.releaseAll) fade = 3;
      if (on && map.tiles.includes(note)) played = ` page ${page} fade ${fade}`;
      else if (on && map.hits.includes(note)) played = ` page ${page}`;
    }
    if (tick < from || tick >= to) out.push(`${tick} ${status} ${note} ${value}${played}`);
  }
  return out;
}
