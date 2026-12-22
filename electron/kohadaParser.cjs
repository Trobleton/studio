const fs = require('fs');
const path = require('path');

const ROW_CATEGORIES = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'];

/**
 * Reads PNG width & height from the 24-byte PNG header (IHDR chunk).
 */
function readPngDimensions(pngPath) {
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
function findAtlasMetaFiles(roots) {
  const results = [];
  const walk = (dir, depth = 0) => {
    if (depth > 5 || !fs.existsSync(dir)) return;
    let entries;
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
function parseSpriteMeta(metaPath) {
  const pngPath = metaPath.replace(/\.meta$/i, '');
  if (!fs.existsSync(pngPath)) return null;

  const text = fs.readFileSync(metaPath, 'utf8');
  const guidMatch = text.match(/^guid:\s*([a-f0-9]+)/m);
  if (!guidMatch) return null;
  const guid = guidMatch[1].trim();

  const { width: atlasW, height: atlasH } = readPngDimensions(pngPath);
  const spritesById = {};
  const spritesByName = {};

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
        const sprite = { guid, x, yTop, width, height, atlasW, atlasH, name };
        if (idM) {
          spritesById[idM[1].trim()] = sprite;
        }
        if (name) {
          spritesByName[name] = sprite;
        }
      }
    }
  }

  return { guid, pngPath, atlasW, atlasH, spritesById, spritesByName };
}

/**
 * Builds an index of all Kohada LX CueDiagramAtlas PNGs near the Unity .asset file.
 */
function buildDiagramIndex(assetPath) {
  const searchRoots = new Set();
  const assetDir = path.dirname(assetPath);
  searchRoots.add(assetDir);
  searchRoots.add(path.join(assetDir, 'Diagrams'));

  // Walk up to find the Unity Assets folder so we also catch KohadaLXUser & Core/Presets/Diagrams
  let cur = assetDir;
  for (let i = 0; i < 6; i++) {
    const base = path.basename(cur).toLowerCase();
    if (base === 'assets') {
      searchRoots.add(path.join(cur, 'KHDakaKohada', 'KohadaLX', 'Core', 'Presets', 'Diagrams'));
      searchRoots.add(path.join(cur, 'KohadaLXUser'));
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const metaFiles = findAtlasMetaFiles(Array.from(searchRoots));
  const byGuid = {};
  const byCueName = {};

  for (const mf of metaFiles) {
    try {
      const parsed = parseSpriteMeta(mf);
      if (!parsed) continue;
      byGuid[parsed.guid] = parsed;
      for (const [spName, sp] of Object.entries(parsed.spritesByName)) {
        // e.g. CueDiagram_I02_BlueAlcove -> I02_BlueAlcove
        const shortName = spName.replace(/^CueDiagram_/, '');
        if (!byCueName[shortName]) {
          byCueName[shortName] = sp;
        }
      }
    } catch (err) {
      console.error('Failed parsing atlas meta:', mf, err.message);
    }
  }

  return { byGuid, byCueName };
}

/**
 * Fast tail-scanning parser for Unity KohadaShow .asset YAML files.
 * Extracts panelPages (name, slots, slotNames, hits, hitNames, glyphs)
 * and resolves every cue/HIT to its exact in-game CueDiagramAtlas sprite rect.
 */
function parseKohadaShowAsset(filePath) {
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

  // Parse fadeBeats & delaySpread per cue name from the `cues:` block right before `panelPages:`
  const cueMetaByName = {};
  const cuesIdx = text.indexOf('\n  cues:');
  if (cuesIdx !== -1 && cuesIdx < idx) {
    const cuesChunk = text.slice(cuesIdx + 1, idx).split(/\r?\n/);
    let curName = null;
    for (let i = 1; i < cuesChunk.length; i++) {
      const l = cuesChunk[i];
      if (l.startsWith('  - name:')) {
        curName = cleanYamlString(l.slice(9));
        if (curName) cueMetaByName[curName] = { fadeBeats: 4, delaySpread: 0 };
      } else if (curName) {
        if (l.startsWith('    fadeBeats:')) {
          const v = parseFloat(l.slice(14));
          if (Number.isFinite(v)) cueMetaByName[curName].fadeBeats = v;
        } else if (l.startsWith('    delaySpread:')) {
          const v = parseFloat(l.slice(16));
          if (Number.isFinite(v)) cueMetaByName[curName].delaySpread = v;
        }
      }
    }
  }

  const lines = text.slice(idx + 1).split(/\r?\n/);
  const pages = [];
  let currentPage = null;
  let currentList = null;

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
      currentList = ['slots', 'slotNames', 'hits', 'hitNames', 'glyphs'].includes(key) ? key : null;
      continue;
    }

    if (currentList) {
      const itemMatch = line.match(/^    - (.*)$/);
      if (itemMatch) {
        if (currentList === 'glyphs') {
          const refStr = itemMatch[1];
          const fid = refStr.match(/fileID:\s*(-?\d+)/);
          const gid = refStr.match(/guid:\s*([a-f0-9]+)/);
          currentPage.glyphs.push(
            fid && gid ? { fileID: fid[1], guid: gid[1] } : null
          );
        } else {
          currentPage[currentList].push(cleanYamlString(itemMatch[1]));
        }
      }
    }
  }

  // Build sprite atlas index and map every cue & hit to its exact sprite rect
  const diagramIndex = buildDiagramIndex(filePath);
  const usedAtlases = {}; // guid -> pngPath

  const resolveSprite = (glyphRef, cueId) => {
    let sp = null;
    if (glyphRef && diagramIndex.byGuid[glyphRef.guid]) {
      const atlas = diagramIndex.byGuid[glyphRef.guid];
      sp = atlas.spritesById[glyphRef.fileID] || null;
    }
    if (!sp && cueId) {
      sp =
        diagramIndex.byCueName[cueId] ||
        diagramIndex.byCueName[cueId.replace(/^Cue_/, '')] ||
        null;
    }
    if (sp && diagramIndex.byGuid[sp.guid]) {
      usedAtlases[sp.guid] = diagramIndex.byGuid[sp.guid].pngPath;
      return {
        guid: sp.guid,
        x: sp.x,
        yTop: sp.yTop,
        width: sp.width,
        height: sp.height,
        atlasW: sp.atlasW,
        atlasH: sp.atlasH,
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
      const meta = cueMetaByName[cueId] || { fadeBeats: 4, delaySpread: 0 };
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
        sprite: resolveSprite(p.glyphs[slot], cueId),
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
        sprite: resolveSprite(p.glyphs[32 + h], hitId),
      });
    }

    return {
      index: pageIdx,
      name: p.name,
      cues,
      hits,
    };
  });

  return {
    sourcePath: filePath,
    showName: path.basename(filePath, '.asset'),
    pages: normalizedPages,
    atlases: usedAtlases,
  };
}

function cleanYamlString(raw) {
  if (!raw) return '';
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

module.exports = { parseKohadaShowAsset };
