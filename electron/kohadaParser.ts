import fs from 'fs';
import path from 'path';

const ROW_CATEGORIES = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'] as const;

export interface ParsedSprite {
  guid: string;
  x: number;
  yTop: number;
  width: number;
  height: number;
  atlasW: number;
  atlasH: number;
  name?: string;
  v: number;
}

interface ParsedAtlas {
  guid: string;
  pngPath: string;
  metaPath: string;
  mtimeMs: number;
  atlasW: number;
  atlasH: number;
  spriteCount: number;
  spritesById: Record<string, ParsedSprite>;
  spritesByName: Record<string, ParsedSprite>;
}

interface DiagramIndex {
  byGuid: Record<string, ParsedAtlas>;
  byCueName: Record<string, ParsedSprite>;
  userAtlases: ParsedAtlas[];
  overrideAtlas: ParsedAtlas | null;
  preferredAtlas: ParsedAtlas | null;
  preferLatestUserAtlas: boolean;
}

export interface ParserOptions {
  atlasOverridePath?: string | null;
  preferLatestUserAtlas?: boolean;
}

interface CueMeta {
  fadeBeats: number;
  delaySpread: number;
  darkMove: boolean;
  sequenceStepBeats: number[];
  sequenceLoop: boolean;
  cueStrobeHz: number;
  cueGain: number;
  rhythm: number;
  rhythmBeats: number;
  rhythmDepth: number;
  parBreathBeats: number;
  laserPanSwing: boolean;
  laserMulticolor: boolean;
  freezeLaserMotion: boolean;
  autopilotLevel: number;
  autopilotFlash: boolean;
}

interface GlyphRef {
  fileID: string;
  guid: string;
}

interface RawPage {
  index: number;
  name: string;
  slots: string[];
  slotNames: string[];
  hits: string[];
  hitNames: string[];
  glyphs: Array<GlyphRef | null>;
}

type StringListKey = 'slots' | 'slotNames' | 'hits' | 'hitNames';
type PageListKey = StringListKey | 'glyphs';

/**
 * Reads PNG width & height from the 24-byte PNG header (IHDR chunk).
 */
function readPngDimensions(pngPath: string): { width: number; height: number } {
  const fd = fs.openSync(pngPath, 'r');
  try {
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { width, height };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Recursively finds all CueDiagramAtlas.png.meta files under search roots.
 */
function findAtlasMetaFiles(roots: string[]): string[] {
  const results: string[] = [];
  const walk = (dir: string, depth = 0): void => {
    if (depth > 5 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('CueDiagramAtlas.png.meta')) {
        results.push(full);
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return results;
}

/**
 * Parses a Unity TextureImporter .png.meta file to extract guid + spriteSheet rects.
 */
function parseSpriteMeta(metaPath: string): ParsedAtlas | null {
  const pngPath = metaPath.replace(/\.meta$/i, '');
  if (!fs.existsSync(pngPath)) return null;

  const text = fs.readFileSync(metaPath, 'utf8');
  const guidMatch = text.match(/^guid:\s*([a-f0-9]+)/m);
  if (!guidMatch) return null;
  const guid = guidMatch[1].trim();

  const stat = fs.statSync(pngPath);
  const mtimeMs = Math.floor(stat.mtimeMs || Date.now());
  const { width: atlasW, height: atlasH } = readPngDimensions(pngPath);
  const spritesById: Record<string, ParsedSprite> = {};
  const spritesByName: Record<string, ParsedSprite> = {};

  const sheetIdx = text.indexOf('  spriteSheet:');
  if (sheetIdx !== -1) {
    const sheetText = text.slice(sheetIdx);
    const blocks = sheetText.split(/\n    - serializedVersion:/);
    for (let i = 1; i < blocks.length; i++) {
      const b = blocks[i];
      const nameM = b.match(/      name:\s*(.+)/);
      const xM = b.match(/        x:\s*([0-9.\-]+)/);
      const yM = b.match(/        y:\s*([0-9.\-]+)/);
      const wM = b.match(/        width:\s*([0-9.\-]+)/);
      const hM = b.match(/        height:\s*([0-9.\-]+)/);
      const idM = b.match(/      internalID:\s*(-?\d+)/);

      if (xM && yM && wM && hM) {
        const x = Math.round(Number(xM[1]));
        const yBottom = Math.round(Number(yM[1]));
        const width = Math.round(Number(wM[1]));
        const height = Math.round(Number(hM[1]));
        // Unity sprite rect y=0 is at the BOTTOM; convert to top-left CSS coordinates
        const yTop = Math.max(0, atlasH - (yBottom + height));
        const name = nameM ? nameM[1].trim() : '';
        const sprite: ParsedSprite = { guid, x, yTop, width, height, atlasW, atlasH, name, v: mtimeMs };
        if (idM) {
          spritesById[idM[1].trim()] = sprite;
        }
        if (name) {
          spritesByName[name] = sprite;
        }
      }
    }
  }

  return {
    guid,
    pngPath,
    metaPath,
    mtimeMs,
    atlasW,
    atlasH,
    spriteCount: Object.keys(spritesByName).length,
    spritesById,
    spritesByName,
  };
}

/**
 * Looks up a sprite inside a single parsed atlas by cueId / displayName.
 */
function findSpriteInAtlas(
  atlas: ParsedAtlas | null,
  cueId: string,
  displayName: string
): ParsedSprite | null {
  if (!atlas || !atlas.spritesByName) return null;
  const candidates: string[] = [];
  if (cueId) {
    candidates.push(`CueDiagram_${cueId}`);
    candidates.push(cueId);
    const stripped = cueId.replace(/^Cue_/, '');
    if (stripped !== cueId) {
      candidates.push(`CueDiagram_${stripped}`);
      candidates.push(stripped);
    }
  }
  if (displayName) {
    const clean = displayName.replace(/\s+/g, '');
    candidates.push(`CueDiagram_${clean}`);
    candidates.push(clean);
  }
  for (const key of candidates) {
    if (atlas.spritesByName[key]) return atlas.spritesByName[key];
  }
  return null;
}

/**
 * Builds an index of all Kohada LX CueDiagramAtlas PNGs near the Unity .asset file.
 * Also discovers all KohadaLXUser atlases sorted newest-first and parses an optional explicit override.
 */
function buildDiagramIndex(assetPath: string, options: ParserOptions = {}): DiagramIndex {
  const searchRoots = new Set<string>();
  const assetDir = path.dirname(assetPath);
  searchRoots.add(assetDir);
  searchRoots.add(path.join(assetDir, 'Diagrams'));

  let userRoot: string | null = null;

  // Walk up to find the Unity Assets folder so we also catch KohadaLXUser & Core/Presets/Diagrams
  let cur = assetDir;
  for (let i = 0; i < 6; i++) {
    const base = path.basename(cur).toLowerCase();
    if (base === 'assets') {
      searchRoots.add(path.join(cur, 'KHDakaKohada', 'KohadaLX', 'Core', 'Presets', 'Diagrams'));
      userRoot = path.join(cur, 'KohadaLXUser');
      searchRoots.add(userRoot);
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const metaFiles = findAtlasMetaFiles(Array.from(searchRoots));
  const byGuid: Record<string, ParsedAtlas> = {};
  const byCueName: Record<string, ParsedSprite> = {};
  const userAtlases: ParsedAtlas[] = [];

  for (const mf of metaFiles) {
    try {
      const parsed = parseSpriteMeta(mf);
      if (!parsed) continue;
      byGuid[parsed.guid] = parsed;
      const isUserAtlas =
        Boolean(userRoot) && parsed.pngPath.toLowerCase().startsWith(userRoot!.toLowerCase());
      if (isUserAtlas && parsed.spriteCount > 0) {
        userAtlases.push(parsed);
      }
      for (const [spName, sp] of Object.entries(parsed.spritesByName)) {
        // e.g. CueDiagram_I02_BlueAlcove -> I02_BlueAlcove
        const shortName = spName.replace(/^CueDiagram_/, '');
        if (!byCueName[shortName]) {
          byCueName[shortName] = sp;
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Failed parsing atlas meta:', mf, message);
    }
  }

  // Sort KohadaLXUser atlases newest-first
  userAtlases.sort((a, b) => b.mtimeMs - a.mtimeMs);

  // Optional explicit atlas override (accepts either .png or .png.meta)
  let overrideAtlas: ParsedAtlas | null = null;
  if (options.atlasOverridePath) {
    const raw = String(options.atlasOverridePath).trim();
    const metaPath = raw.endsWith('.meta') ? raw : `${raw}.meta`;
    if (fs.existsSync(metaPath)) {
      try {
        overrideAtlas = parseSpriteMeta(metaPath);
        if (overrideAtlas) {
          byGuid[overrideAtlas.guid] = overrideAtlas;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('Failed parsing override atlas meta:', metaPath, message);
      }
    }
  }

  const preferLatestUserAtlas = options.preferLatestUserAtlas !== false;
  const preferredAtlas =
    overrideAtlas || (preferLatestUserAtlas && userAtlases.length > 0 ? userAtlases[0] : null);

  return {
    byGuid,
    byCueName,
    userAtlases,
    overrideAtlas,
    preferredAtlas,
    preferLatestUserAtlas,
  };
}

/**
 * Fast tail-scanning parser for Unity KohadaShow .asset YAML files.
 * Extracts panelPages (name, slots, slotNames, hits, hitNames, glyphs)
 * and resolves every cue/HIT to its exact in-game CueDiagramAtlas sprite rect.
 */
export function parseKohadaShowAsset(filePath: string, options: ParserOptions = {}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = fs.statSync(filePath);
  const tailSize = Math.min(stat.size, 3 * 1024 * 1024); // Last 3MB covers both cues: and panelPages:
  const fd = fs.openSync(filePath, 'r');
  let text = '';
  try {
    const buf = Buffer.alloc(tailSize);
    fs.readSync(fd, buf, 0, tailSize, stat.size - tailSize);
    text = buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }

  let idx = text.indexOf('\n  panelPages:');
  if (idx === -1) {
    text = fs.readFileSync(filePath, 'utf8');
    idx = text.indexOf('\n  panelPages:');
    if (idx === -1) {
      throw new Error('Could not find panelPages in this Unity .asset file.');
    }
  }

  // Parse rich behavior metadata per cue name from the `cues:` block right before `panelPages:`
  const cueMetaByName: Record<string, CueMeta> = {};
  const cuesIdx = text.indexOf('\n  cues:');
  if (cuesIdx !== -1 && cuesIdx < idx) {
    const cuesChunk = text.slice(cuesIdx + 1, idx).split(/\r?\n/);
    let curName: string | null = null;
    let inStepBeats = false;
    let inAutopilot = false;

    for (let i = 1; i < cuesChunk.length; i++) {
      const l = cuesChunk[i];
      if (l.startsWith('  - name:')) {
        curName = cleanYamlString(l.slice(9));
        inStepBeats = false;
        inAutopilot = false;
        if (curName) {
          cueMetaByName[curName] = {
            fadeBeats: 4,
            delaySpread: 0,
            darkMove: false,
            sequenceStepBeats: [],
            sequenceLoop: true,
            cueStrobeHz: 0,
            cueGain: 1,
            rhythm: 0,
            rhythmBeats: 0,
            rhythmDepth: 0,
            parBreathBeats: 0,
            laserPanSwing: false,
            laserMulticolor: false,
            freezeLaserMotion: true,
            autopilotLevel: 0,
            autopilotFlash: false,
          };
        }
        continue;
      }
      if (!curName) continue;
      const m = cueMetaByName[curName];

      if (l.startsWith('    sequenceStepBeats:')) {
        inStepBeats = true;
        inAutopilot = false;
        continue;
      }
      if (inStepBeats) {
        if (l.startsWith('    - ')) {
          const v = parseFloat(l.slice(6));
          if (Number.isFinite(v) && v > 0) m.sequenceStepBeats.push(v);
          continue;
        }
        inStepBeats = false;
      }

      if (l.startsWith('    autopilot:')) {
        inAutopilot = true;
        continue;
      }
      if (inAutopilot) {
        if (l.startsWith('      level:')) {
          const v = parseInt(l.slice(12), 10);
          if (Number.isFinite(v)) m.autopilotLevel = v;
          continue;
        }
        if (l.startsWith('      flash:')) {
          m.autopilotFlash = parseInt(l.slice(12), 10) === 1;
          continue;
        }
        if (!l.startsWith('      ')) inAutopilot = false;
      }

      if (l.startsWith('    fadeBeats:')) {
        const v = parseFloat(l.slice(14));
        if (Number.isFinite(v)) m.fadeBeats = v;
      } else if (l.startsWith('    delaySpread:')) {
        const v = parseFloat(l.slice(16));
        if (Number.isFinite(v)) m.delaySpread = v;
      } else if (l.startsWith('    darkMove:')) {
        m.darkMove = parseInt(l.slice(13), 10) === 1;
      } else if (l.startsWith('    sequenceLoop:')) {
        m.sequenceLoop = parseInt(l.slice(17), 10) === 1;
      } else if (l.startsWith('    cueStrobeHz:')) {
        const v = parseFloat(l.slice(16));
        if (Number.isFinite(v)) m.cueStrobeHz = Number(v.toFixed(1));
      } else if (l.startsWith('    cueGain:')) {
        const v = parseFloat(l.slice(12));
        if (Number.isFinite(v)) m.cueGain = Number(v.toFixed(2));
      } else if (l.startsWith('    rhythm:')) {
        const v = parseInt(l.slice(11), 10);
        if (Number.isFinite(v)) m.rhythm = v;
      } else if (l.startsWith('    rhythmBeats:')) {
        const v = parseFloat(l.slice(16));
        if (Number.isFinite(v)) m.rhythmBeats = v;
      } else if (l.startsWith('    rhythmDepth:')) {
        const v = parseFloat(l.slice(16));
        if (Number.isFinite(v)) m.rhythmDepth = Number(v.toFixed(2));
      } else if (l.startsWith('    parBreathBeats:')) {
        const v = parseFloat(l.slice(19));
        if (Number.isFinite(v)) m.parBreathBeats = v;
      } else if (l.startsWith('    laserPanSwing:')) {
        m.laserPanSwing = parseInt(l.slice(18), 10) === 1;
      } else if (l.startsWith('    laserMulticolor:')) {
        m.laserMulticolor = parseInt(l.slice(20), 10) === 1;
      } else if (l.startsWith('    freezeLaserMotion:')) {
        m.freezeLaserMotion = parseInt(l.slice(22), 10) === 1;
      }
    }
  }

  function summarizeCueBehavior(meta: CueMeta) {
    const steps = meta.sequenceStepBeats || [];
    const totalBeats = Number(steps.reduce((a, b) => a + b, 0).toFixed(2));
    const hasSteps = steps.length > 0 && totalBeats > 0;
    const playMode: 'loop' | 'oneshot' | 'hold' = hasSteps
      ? meta.sequenceLoop
        ? 'loop'
        : 'oneshot'
      : 'hold';
    const parts: string[] = [];
    if (playMode === 'loop') {
      parts.push(`Loops ${steps.length}-step sequence (${totalBeats} bt)`);
    } else if (playMode === 'oneshot') {
      parts.push(`One-shot ${steps.length}-step (${totalBeats} bt) → holds last look`);
    } else {
      parts.push('Static hold look');
    }
    if (meta.cueStrobeHz > 0) parts.push(`Strobe ${meta.cueStrobeHz}Hz`);
    if (meta.rhythm > 0 && meta.rhythmDepth > 0) parts.push(`Pulse ${meta.rhythmBeats || 1}bt`);
    if (meta.parBreathBeats > 0) parts.push(`Breath ${meta.parBreathBeats}bt`);
    if (meta.darkMove) parts.push('Dark Move');
    if (meta.laserPanSwing) parts.push('Laser Swing');
    return {
      playMode,
      sequenceTotalBeats: totalBeats,
      behaviorSummary: parts.join(' · '),
    };
  }

  const lines = text.slice(idx + 1).split(/\r?\n/);
  const pages: RawPage[] = [];
  let currentPage: RawPage | null = null;
  let currentList: PageListKey | null = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^  [a-zA-Z_]/.test(line) && !line.startsWith('  - ')) {
      break;
    }

    const pageMatch = line.match(/^  - name:\s*(.*)$/);
    if (pageMatch) {
      currentPage = {
        index: pages.length,
        name: cleanYamlString(pageMatch[1]) || `PAGE ${pages.length + 1}`,
        slots: [],
        slotNames: [],
        hits: [],
        hitNames: [],
        glyphs: [],
      };
      pages.push(currentPage);
      currentList = null;
      continue;
    }

    if (!currentPage) continue;

    const listMatch = line.match(/^    (slots|slotNames|hits|hitNames|glyphs|glyphColors):/);
    if (listMatch) {
      const key = listMatch[1];
      currentList =
        key === 'slots' ||
        key === 'slotNames' ||
        key === 'hits' ||
        key === 'hitNames' ||
        key === 'glyphs'
          ? key
          : null;
      continue;
    }

    if (currentList) {
      const itemMatch = line.match(/^    - (.*)$/);
      if (itemMatch) {
        if (currentList === 'glyphs') {
          const refStr = itemMatch[1];
          const fid = refStr.match(/fileID:\s*(-?\d+)/);
          const gid = refStr.match(/guid:\s*([a-f0-9]+)/);
          currentPage.glyphs.push(fid && gid ? { fileID: fid[1], guid: gid[1] } : null);
        } else {
          currentPage[currentList].push(cleanYamlString(itemMatch[1]));
        }
      }
    }
  }

  // Build sprite atlas index and map every cue & hit to its exact sprite rect
  const diagramIndex = buildDiagramIndex(filePath, options);
  const usedAtlases: Record<string, string> = {};
  let preferredMatchedCount = 0;
  let totalResolvedSprites = 0;

  const resolveSprite = (
    glyphRef: GlyphRef | null | undefined,
    cueId: string,
    displayName: string
  ) => {
    let sp: ParsedSprite | null = null;
    let fromPreferred = false;

    // 1. Prefer explicit custom atlas override or latest baked KohadaLXUser atlas (matched by cueId/name)
    if (diagramIndex.preferredAtlas) {
      sp = findSpriteInAtlas(diagramIndex.preferredAtlas, cueId, displayName);
      if (sp) fromPreferred = true;
    }

    // 2. Fallback to the exact GUID + fileID referenced in the .asset's glyphs list
    if (!sp && glyphRef && diagramIndex.byGuid[glyphRef.guid]) {
      const atlas = diagramIndex.byGuid[glyphRef.guid];
      sp = atlas.spritesById[glyphRef.fileID] || null;
    }

    // 3. Fallback to any discovered atlas by cue name
    if (!sp && cueId) {
      sp =
        diagramIndex.byCueName[cueId] ||
        diagramIndex.byCueName[cueId.replace(/^Cue_/, '')] ||
        null;
    }

    if (sp && diagramIndex.byGuid[sp.guid]) {
      const owner = diagramIndex.byGuid[sp.guid];
      usedAtlases[sp.guid] = owner.pngPath;
      totalResolvedSprites++;
      if (fromPreferred) preferredMatchedCount++;
      return {
        guid: sp.guid,
        x: sp.x,
        yTop: sp.yTop,
        width: sp.width,
        height: sp.height,
        atlasW: sp.atlasW,
        atlasH: sp.atlasH,
        v: sp.v || owner.mtimeMs || 0,
      };
    }
    return null;
  };

  const normalizedPages = pages.map((p, pageIdx) => {
    const cues = [];
    for (let slot = 0; slot < 32; slot++) {
      const row = Math.floor(slot / 8);
      const col = slot % 8;
      const cueId = p.slots[slot] || '';
      const displayName = p.slotNames[slot] || cueId || `Cue ${slot + 1}`;
      const meta: CueMeta = cueMetaByName[cueId] || {
        fadeBeats: 4,
        delaySpread: 0,
        darkMove: false,
        sequenceStepBeats: [],
        sequenceLoop: true,
        cueStrobeHz: 0,
        cueGain: 1,
        rhythm: 0,
        rhythmBeats: 0,
        rhythmDepth: 0,
        parBreathBeats: 0,
        laserPanSwing: false,
        laserMulticolor: false,
        freezeLaserMotion: true,
        autopilotLevel: 0,
        autopilotFlash: false,
      };
      const behavior = summarizeCueBehavior(meta);
      cues.push({
        page: pageIdx,
        slot,
        row,
        col,
        category: ROW_CATEGORIES[row] || 'AMBIENT',
        cueId,
        name: displayName,
        empty: !cueId && !p.slotNames[slot],
        fadeBeats: meta.fadeBeats,
        delaySpread: meta.delaySpread,
        darkMove: meta.darkMove,
        sequenceStepBeats: meta.sequenceStepBeats,
        sequenceTotalBeats: behavior.sequenceTotalBeats,
        sequenceLoop: meta.sequenceLoop,
        playMode: behavior.playMode,
        cueStrobeHz: meta.cueStrobeHz,
        cueGain: meta.cueGain,
        rhythm: meta.rhythm,
        rhythmBeats: meta.rhythmBeats,
        rhythmDepth: meta.rhythmDepth,
        parBreathBeats: meta.parBreathBeats,
        laserPanSwing: meta.laserPanSwing,
        laserMulticolor: meta.laserMulticolor,
        behaviorSummary: behavior.behaviorSummary,
        sprite: resolveSprite(p.glyphs[slot], cueId, displayName),
      });
    }

    const hits = [];
    for (let h = 0; h < 8; h++) {
      const hitId = p.hits[h] || '';
      const displayName = p.hitNames[h] || hitId || `HIT ${h + 1}`;
      const meta = cueMetaByName[hitId] || { fadeBeats: 0, delaySpread: 0 };
      hits.push({
        page: pageIdx,
        index: h,
        cueId: hitId,
        name: displayName,
        empty: !hitId && !p.hitNames[h],
        fadeBeats: meta.fadeBeats,
        delaySpread: meta.delaySpread,
        sprite: resolveSprite(p.glyphs[32 + h], hitId, displayName),
      });
    }

    return {
      index: pageIdx,
      name: p.name,
      cues,
      hits,
    };
  });

  const atlasMode = diagramIndex.overrideAtlas
    ? 'custom'
    : diagramIndex.preferredAtlas
      ? 'latest-user'
      : 'asset-default';

  return {
    sourcePath: filePath,
    showName: path.basename(filePath, '.asset'),
    pages: normalizedPages,
    atlases: usedAtlases,
    atlasInfo: {
      mode: atlasMode,
      activeAtlasPath: diagramIndex.preferredAtlas?.pngPath || null,
      activeAtlasMtimeMs: diagramIndex.preferredAtlas?.mtimeMs || null,
      overridePath: options.atlasOverridePath || null,
      preferLatestUserAtlas: diagramIndex.preferLatestUserAtlas,
      matchedPreferredSprites: preferredMatchedCount,
      totalResolvedSprites,
      availableUserAtlases: diagramIndex.userAtlases.map((a) => ({
        path: a.pngPath,
        guid: a.guid,
        mtimeMs: a.mtimeMs,
        spriteCount: a.spriteCount,
        folder: path.basename(path.dirname(path.dirname(a.pngPath))),
      })),
      loadedAt: Date.now(),
    },
  };
}

function cleanYamlString(raw: string | undefined): string {
  if (!raw) return '';
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}
