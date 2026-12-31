// What each look of the venue's .asset lights, step by step, in words. An agent reads it next to the cue
// diagram: Kohada LX only draws the first step of a look, and a look can spend most of its time on a
// later one.
//
// The asset lists rules ("spots on the roof, the left twelfth: 0%"). Kohada LX applies them in order to
// the real rig, which is in the scene and not in the asset. So they are applied here to a stand-in: for
// each fixture type and place, the rows the asset mentions, with COLUMNS positions from left to right.
// That gives what is on, its color and about how bright, but no exact fixture counts.
//
// The asset also has rules for lights this room does not have (Kohada LX skips them). The tables Kohada LX
// bakes for the shader say which types each cue really lights, so they are used to find those rows.
import fs from 'fs';
import path from 'path';
import type { CueStep } from './mcpTypes';

const COLUMNS = 24;

interface Entry {
  [field: string]: string;
}
interface Cell {
  level: number;
  color: string;
  move: string;
  aim: string;
  /** 0 is a wide beam and 1 a narrow one. */
  zoom: number;
  /** Kohada LX never lets the light go below this. It has its own color when it does the lighting. */
  floor?: { level: number; color: string };
}

/** Beams first, because they shape a look. */
const TYPES: Record<string, string> = {
  SPOT: 'spot beams', WASH: 'wash beams', LASER: 'lasers', BAR: 'light bars', LINE: 'light lines', FLOORBAR: 'floor bars',
  PAR: 'pars', STROBE: 'strobe panels', BLINDER: 'blinders',
};
const PLACES: Record<string, string> = {
  ROOF: 'roof', HEADER: 'over the stage', SIDE: 'sides', LIP: 'stage edge', BACK_FLOOR: 'back floor', SIDE_FLOOR: 'side floor', LASER_LOW: 'low',
};
/** By Kohada LX's Osc. */
const MOVES = ['', 'swinging left-right', 'nodding up-down', 'circling', 'drawing figure eights', 'sweeping sideways', 'sweeping sideways', 'sweeping up-down', 'sweeping up-down'];
/** By Kohada LX's Rule. 5 keeps the aim. */
const AIMS = ['crossing at one point', 'spreading from one point', 'parallel', 'straight down', 'down', '', 'fanned out'];
/** By Kohada LX's RhythmId. */
const RHYTHMS = [
  '', 'chase', 'pulse', 'alternating halves', 'ramp up', 'hit and fade', 'swell up and down', 'on-off', 'smooth wave', 'slow breathing',
  'wipe', 'bouncing light', 'running comet', 'sparkle', 'random levels', 'stairs', 'hit and decay',
];

const num = (value: string | undefined, fallback = 0) => (value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback);
const short = (value: number) => String(Number(value.toFixed(2)));

/** `{r: 1, g: 0.5, b: 0, a: 1}` as a word. */
export function colorWord(text: string | undefined): string {
  const [r, g, b] = ['r', 'g', 'b'].map((key) => num(new RegExp(`\\b${key}: ([\\d.eE+-]+)`).exec(text ?? '')?.[1], 1));
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (max <= 0) return 'dark';
  const strength = spread / max;
  if (strength < 0.12) return 'white';
  const hue = (60 * (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4)) % 360;
  if (strength < 0.35) return hue < 70 || hue > 330 ? 'warm white' : hue > 180 && hue < 270 ? 'cool white' : 'white';
  const names: Array<[number, string]> = [[14, 'red'], [32, 'orange'], [50, 'amber'], [70, 'yellow'], [165, 'green'], [200, 'cyan'], [252, 'blue'], [290, 'purple'], [325, 'magenta'], [346, 'pink']];
  return names.find(([end]) => hue < end)?.[1] ?? 'red';
}

/** Names by how often they come up, the most common first. */
const common = (names: string[], most: number) => {
  const count = new Map<string, number>();
  for (const name of names) if (name) count.set(name, (count.get(name) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, most).map(([name]) => name);
};

/** Blocks of a YAML list whose items start with `head`, as [first line, rest]. */
const blocks = (text: string, head: string) =>
  text.split(`\n${head}`).slice(1).map((block) => {
    const end = block.indexOf('\n');
    return end < 0 ? { first: block, rest: '' } : { first: block.slice(0, end), rest: block.slice(end) };
  });
const fieldsOf = (text: string, indent: string): Entry => {
  const out: Entry = {};
  for (const [, key, value] of text.matchAll(new RegExp(`\\n${indent}(\\w+): ([^\\n]*)`, 'g'))) out[key] = value.trim();
  return out;
};
/** Unity writes a list of whole numbers as hex. */
const intsOf = (hex: string | undefined): number[] => {
  const bytes = Buffer.from(/^[0-9a-f]*$/i.test(hex ?? '') ? (hex as string) : '', 'hex');
  return Array.from({ length: Math.floor(bytes.length / 4) }, (_, i) => bytes.readInt32LE(i * 4));
};
const plain = (name: string) => name.trim().replace(/^(['"])(.*)\1$/, '$2');

/** Kohada LX's ShowEngine defaults: a wide beam spreads its light, so it looks dimmer. */
const ZOOM_GAIN = [1.6, 0.45];
const ZOOM = 0.3;
const lit = (cell: Cell, gain: number) => Math.min(1, cell.level * (ZOOM_GAIN[0] + (ZOOM_GAIN[1] - ZOOM_GAIN[0]) * cell.zoom)) * gain;

/** What Kohada LX baked for this room: how many cues, and the fixture types that cue `index` lights. */
export interface BakedLights {
  cues: number;
  has: (type: string) => boolean;
  lights: (index: number, type: string) => boolean;
}
/** By Kohada LX's FixtureProfile. */
const PROFILES = ['SPOT', 'WASH', 'LASER', 'PAR', 'STROBE', 'BLINDER', 'BAR', 'LINE', 'FLOORBAR'];

/** Finds the baked tables next to a cue atlas (`<build>/UI/x.png` and `<build>/Build/`). Null when they are not as expected. */
export function readBakedLights(atlasPaths: readonly string[]): BakedLights | null {
  for (const atlas of atlasPaths) {
    try {
      const folder = path.join(path.dirname(atlas), '..', 'Build');
      const files = fs.readdirSync(folder).map((name) => path.join(folder, name));
      const texture = (kind: string) => {
        const newest = files
          .filter((file) => path.basename(file).startsWith(`T_KohadaLX_${kind}_`) && file.endsWith('.asset'))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
        const text = fs.readFileSync(newest, 'utf8');
        const field = (name: string) => Number(new RegExp(`\\n  ${name}: (\\d+)`).exec(text)?.[1]);
        const data = Buffer.from(/_typelessdata: ([0-9a-f]+)/.exec(text)?.[1] ?? '', 'hex');
        return { width: field('m_Width'), height: field('m_Height'), format: field('m_TextureFormat'), data };
      };
      // Groups: 4 floats per light, the second is its type. ShowA: 4 half floats per light and cue, the fourth is its level.
      const [groups, show] = [texture('Groups'), texture('ShowA')];
      const width = groups.width;
      if (groups.format !== 20 || show.format !== 17 || show.width !== width || groups.data.length < width * 16 || show.data.length < width * show.height * 8) continue;
      const types = Array.from({ length: width }, (_, i) => PROFILES[Math.round(groups.data.readFloatLE(i * 16 + 4) * 8)]);
      // 0x211F is the half float just above 0.01.
      const on = (index: number, i: number) => show.data.readUInt16LE((index * width + i) * 8 + 6) >= 0x211f;
      return {
        cues: show.height,
        has: (type) => types.includes(type),
        lights: (index, type) => types.some((name, i) => name === type && on(index, i)),
      };
    } catch {
      // No build here, or another version of it.
    }
  }
  return null;
}

export type StepReader = (cueId: string) => CueStep[];

/** Returns a reader of one look's steps. Empty for a look that is not there. */
export function parseCueSteps(source: string, baked: BakedLights | null = null): StepReader {
  const text = source.replace(/\r\n/g, '\n');
  const cuesAt = text.indexOf('\n  cues:');
  const looksAt = text.indexOf('\n  looks:');
  if (cuesAt < 0 || looksAt < 0 || looksAt > cuesAt) return () => [];
  const pagesAt = text.indexOf('\n  panelPages:', cuesAt);
  const looks = blocks(text.slice(looksAt, cuesAt), '  - name: ');
  const cues = blocks(text.slice(cuesAt, pagesAt < 0 ? undefined : pagesAt), '  - name: ');
  const cueAt = new Map(cues.map((cue, i) => [plain(cue.first), i]));

  // How many rows each type has in each place: the highest one that any rule names.
  const rows = new Map<string, number>();
  const list = (value: string | undefined, all: string[]) => (value ? value.split(';').map((s) => s.trim()).filter((s) => all.includes(s)) : all);
  const spots = (entry: Entry) => list(entry.types, Object.keys(TYPES)).flatMap((type) => list(entry.groups, Object.keys(PLACES)).map((place) => `${type} ${place}`));
  /** What a rule names itself. "All types everywhere" says nothing about what is there. */
  for (const [, types, groups, line] of text.slice(looksAt, cuesAt).matchAll(/\n {6}types: (\w+)\n {6}groups: (\w+)\n[^-]*?\n {6}line: (-?\d+)/g)) {
    const key = `${types} ${groups}`;
    rows.set(key, Math.max(rows.get(key) ?? 1, Number(line) + 1));
  }

  // Looks are shared between cues, so each is read once.
  const rules = new Map<number, Entry[]>();
  const rulesOf = (look: number): Entry[] => {
    const known = rules.get(look) ?? blocks(looks[look]?.rest ?? '', '    - groupTag:').map(({ rest }) => fieldsOf(rest, '      '));
    rules.set(look, known);
    return known;
  };

  const light = (cue: Entry): Map<string, Cell[]> => {
    const rig = new Map<string, Cell[]>([...rows].map(([key, count]) => [key, Array.from({ length: count * COLUMNS }, () => ({ level: 0, color: 'white', move: '', aim: '', zoom: ZOOM }))]));
    for (const look of intsOf(cue.looks)) {
      for (const entry of rulesOf(look)) {
        // A rule with no types selects by position in the scene, which is not known here.
        if (entry.venueSelect !== '1') continue;
        const [pattern, from, to, line] = [num(entry.pattern), num(entry.from), num(entry.to, 1), num(entry.line, -1)];
        const [every, phase] = [Math.max(1, num(entry.every, 2)), num(entry.phase)];
        const level = entry.setIntensity === '1' ? num(entry.intensity) : null;
        const floor = entry.setFloor === '1' ? { level: num(entry.floor), color: entry.setFloorColor === '1' ? colorWord(entry.floorColor) : '' } : null;
        const color = entry.setColor === '1' ? colorWord(entry.color) : null;
        const zoom = entry.setZoom === '1' ? num(entry.zoom) : null;
        const rule = num(entry.rule);
        const move = num(entry.oscMove) > 0 && num(entry.oscAmp) > 0 ? `${MOVES[num(entry.oscMove)] ?? 'moving'} over ${short(num(entry.oscBeats, 4))} beats` : '';
        const whole = pattern === 0 || (pattern !== 4 && from <= 0 && to >= 1);
        for (const key of spots(entry)) {
          const cells = rig.get(key) ?? [];
          const count = cells.length / COLUMNS;
          cells.forEach((cell, i) => {
            const [row, column] = [Math.floor(i / COLUMNS), i % COLUMNS];
            if (line >= 0 && row !== line) return;
            const across = (column + 0.5) / COLUMNS;
            const rank = pattern === 2 && count > 1 ? (row + 0.5) / count : pattern === 3 ? Math.abs(across - 0.5) * 2 : across;
            if (pattern === 4 ? column % every !== phase : !whole && (rank < from || rank >= to)) return;
            if (level !== null) [cell.level, cell.floor] = [level, undefined];
            if (floor) cell.floor = floor;
            if (color) cell.color = color;
            if (zoom !== null) cell.zoom = zoom;
            if (rule === 5) return;
            // Rules for single fixtures each aim at their own point, which says nothing about the whole.
            cell.aim = whole ? (AIMS[rule] ?? '') : '';
            cell.move = move;
          });
        }
      }
    }
    const gain = num(cue.cueGain, 1);
    for (const cell of [...rig.values()].flat()) {
      cell.level = lit(cell, 1);
      if (cell.floor && cell.level < cell.floor.level) [cell.level, cell.color] = [cell.floor.level, cell.floor.color || cell.color];
      cell.level *= gain;
    }
    return rig;
  };

  // Rows this room does not have: the asset lights them and Kohada LX's tables say that type stays dark.
  const absent = new Set<string>();
  if (baked?.cues === cues.length) {
    const votes = new Map<string, number>();
    cues.forEach(({ rest }, index) => {
      const byType = new Map<string, string[]>();
      for (const [key, cells] of light(fieldsOf(rest, '    '))) {
        const type = key.split(' ')[0];
        for (let row = 0; row * COLUMNS < cells.length; row++) {
          if (cells.slice(row * COLUMNS, (row + 1) * COLUMNS).every((cell) => cell.level >= 0.02)) byType.set(type, [...(byType.get(type) ?? []), `${key} ${row}`]);
        }
      }
      for (const [type, lines] of byType) {
        if (!baked.lights(index, type)) for (const line of lines) votes.set(line, (votes.get(line) ?? 0) - 1);
        else if (lines.length === 1) votes.set(lines[0], (votes.get(lines[0]) ?? 0) + 1);
      }
    });
    for (const [line, vote] of votes) if (vote < 0) absent.add(line);
  }

  const describe = (index: number): string[] => {
    const cue = fieldsOf(cues[index]?.rest ?? '', '    ');
    const rigAsWritten = light(cue);
    const rig = new Map([...rigAsWritten].map(([key, cells]) => [key, cells.filter((_, i) => !absent.has(`${key} ${Math.floor(i / COLUMNS)}`))]));
    const parts = Object.entries(TYPES).flatMap(([type, name]) => {
      if (baked && (!baked.has(type) || (baked.cues === cues.length && !baked.lights(index, type)))) return [];
      const placesIn = (of: Map<string, Cell[]>) => Object.keys(PLACES).filter((place) => of.get(`${type} ${place}`)?.some((cell) => cell.level >= 0.01));
      // Lit for certain, so when every row of it was taken for absent, that guess was wrong here.
      const from = placesIn(rig).length ? rig : rigAsWritten;
      const places = placesIn(from);
      const all = places.flatMap((place) => from.get(`${type} ${place}`) as Cell[]);
      const lit = all.filter((cell) => cell.level >= 0.01);
      if (!lit.length) return [];
      const levels = lit.map((cell) => Math.min(100, Math.max(1, Math.round(cell.level * 100))));
      const [low, high] = [Math.min(...levels), Math.max(...levels)];
      const moving = type === 'SPOT' || type === 'WASH';
      const extra = moving ? [...common(lit.map((cell) => cell.aim), 1), ...common(lit.map((cell) => cell.move), 1)] : [];
      const where = places.map((place) => PLACES[place]).join(', ');
      return [
        `${lit.length < all.length * 0.7 ? 'some ' : ''}${name} (${where}) ${common(lit.map((cell) => cell.color), 3).join('+')} ${low === high ? high : `${low}-${high}`}%${extra.length ? `, ${extra.join(', ')}` : ''}`,
      ];
    });
    const rhythm = num(cue.rhythmDepth) > 0 ? RHYTHMS[num(cue.rhythm)] : '';
    if (rhythm) parts.push(`dimmer: ${rhythm}, every ${short(num(cue.rhythmBeats, 1))} beats`);
    if (num(cue.cueStrobeHz) > 0) parts.push(`strobing at ${short(num(cue.cueStrobeHz))} Hz`);
    if (cue.laserMulticolor === '1') parts.push('lasers in many colors');
    return parts;
  };

  return (cueId) => {
    const index = cueAt.get(cueId);
    if (index === undefined) return [];
    const { rest } = cues[index];
    const steps = intsOf(fieldsOf(rest, '    ').sequenceSteps);
    const beats = (/\n {4}sequenceStepBeats:((?:\n {4}- [^\n]*)*)/.exec(rest)?.[1] ?? '').split('\n    - ').slice(1).map(Number);
    return steps.length ? steps.map((step, i) => ({ beats: beats[i] || 0, lights: describe(step) })) : [{ beats: 0, lights: describe(index) }];
  };
}

let last: { key: string; read: StepReader } | null = null;

/** The steps of these looks, by cue id. The file is some 30 MB, so it is read once and again when it changed. */
export function readCueSteps(assetPath: string, cueIds: readonly string[], atlasPaths: readonly string[] = []): Record<string, CueStep[]> {
  const { mtimeMs, size } = fs.statSync(assetPath);
  const key = [assetPath, mtimeMs, size, ...atlasPaths].join('|');
  if (last?.key !== key) last = { key, read: parseCueSteps(fs.readFileSync(assetPath, 'utf8'), readBakedLights(atlasPaths)) };
  const { read } = last;
  return Object.fromEntries(cueIds.map((id) => [id, read(id)]));
}
