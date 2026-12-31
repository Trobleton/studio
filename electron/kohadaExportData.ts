// Extracts the full Kohada show asset data needed by the show bundle compiler
// (src/lib/showBundle/compile.ts) without modifying electron/kohadaParser.ts.
// Pure Node (no Electron imports) so it can be unit-tested directly.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseKohadaShowAsset, type ParserOptions } from './kohadaParser';

export interface KohadaExportIdentity {
  version: string;
  assetName: string;
  assetGuid: string;
  assetSha256: string;
  buildId: number | null;
  idleCueName: string;
  houseCueName: string;
}

export interface KohadaExportTile {
  cueId: string;
  name: string;
}

export interface KohadaExportPage {
  cues: KohadaExportTile[];
  hits: KohadaExportTile[];
}

export interface KohadaExportCue {
  name: string;
  freezeEffectsOnHitRelease: boolean;
}

export interface KohadaExportData {
  sourcePath: string;
  identity: KohadaExportIdentity;
  pages: KohadaExportPage[];
  cues: KohadaExportCue[];
}

function cleanYamlString(raw: string | undefined): string {
  if (!raw) return '';
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

function findUnityAssetsRoot(assetPath: string): string | null {
  let cur = path.dirname(path.resolve(assetPath));
  for (let i = 0; i < 8; i++) {
    if (path.basename(cur).toLowerCase() === 'assets') return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function readKohadaCoreVersion(assetPath: string): string {
  const assetsRoot = findUnityAssetsRoot(assetPath);
  if (!assetsRoot) return '';
  const corePath = path.join(assetsRoot, 'KHDakaKohada', 'KohadaLX', 'Versions', 'Core.json');
  try {
    if (!fs.existsSync(corePath)) return '';
    const parsed = JSON.parse(fs.readFileSync(corePath, 'utf8')) as { version?: unknown };
    return typeof parsed?.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return '';
  }
}

function readAssetMetaGuid(assetPath: string): string {
  const metaPath = `${assetPath}.meta`;
  try {
    if (!fs.existsSync(metaPath)) return '';
    const text = fs.readFileSync(metaPath, 'utf8');
    const match = text.match(/^guid:\s*([0-9a-fA-F]{32})\b/m);
    return match ? match[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

function extractCuesFromYaml(text: string): KohadaExportCue[] {
  const cuesIdx = text.indexOf('\n  cues:');
  if (cuesIdx === -1) return [];

  const lines = text.slice(cuesIdx + 1).split(/\r?\n/);
  const cues: KohadaExportCue[] = [];
  let current: KohadaExportCue | null = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    // End of `cues:` block when another top-level MonoBehaviour field starts.
    if (/^  [a-zA-Z_]/.test(line) && !line.startsWith('  - ')) {
      break;
    }
    if (line.startsWith('  - name:')) {
      const name = cleanYamlString(line.slice(9));
      current = { name, freezeEffectsOnHitRelease: false };
      cues.push(current);
      continue;
    }
    if (current && /^    freezeEffectsOnHitRelease:\s*1\b/.test(line)) {
      current.freezeEffectsOnHitRelease = true;
    }
  }
  return cues;
}

/**
 * Loads everything `compileShow` needs about a KohadaShow Unity `.asset`:
 * - identity (Core.json version, m_Name, .meta GUID, full-file SHA-256, idleCue, houseCue)
 * - pages (from Studio's existing parseKohadaShowAsset, stripped of preview sprites)
 * - full cues[] list with `freezeEffectsOnHitRelease`
 *
 * `buildId` is always null (source show assets do not carry an applied build ID).
 * `rendererCueNames` is intentionally omitted because it lives only in Unity `.unity`
 * scene files, which are not configured in Studio and are expensive/fragile to scan.
 */
export function loadKohadaExportData(
  filePath: string,
  parserOptions: ParserOptions = {}
): KohadaExportData {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Kohada show asset not found: ${filePath || '(none configured)'}`);
  }

  const resolvedPath = path.resolve(filePath);
  const bytes = fs.readFileSync(resolvedPath);
  const assetSha256 = createHash('sha256').update(bytes).digest('hex');

  // m_Name is near the top; cues/panelPages/idleCue/houseCue are near the tail.
  // Slice header & tail first to avoid decoding ~30 MB of `looks:` into UTF-8; fall back to full text if needed.
  const headText = bytes.subarray(0, Math.min(bytes.length, 16 * 1024)).toString('utf8');
  const tailStart = Math.max(0, bytes.length - 4 * 1024 * 1024);
  let tailText = bytes.subarray(tailStart).toString('utf8');
  if (tailStart > 0 && tailText.indexOf('\n  cues:') === -1) {
    tailText = bytes.toString('utf8');
  }

  const nameMatch = headText.match(/^  m_Name:\s*(.+)$/m) || tailText.match(/^  m_Name:\s*(.+)$/m);
  const idleMatch = tailText.match(/^  idleCue:\s*(.+)$/m);
  const houseMatch = tailText.match(/^  houseCue:\s*(.+)$/m);

  const cues = extractCuesFromYaml(tailText);
  const parsed = parseKohadaShowAsset(resolvedPath, parserOptions);
  const pages: KohadaExportPage[] = parsed.pages.map((p) => ({
    cues: p.cues.map((c) => ({ cueId: c.cueId, name: c.name })),
    hits: p.hits.map((h) => ({ cueId: h.cueId, name: h.name })),
  }));

  return {
    sourcePath: resolvedPath,
    identity: {
      version: readKohadaCoreVersion(resolvedPath),
      assetName: cleanYamlString(nameMatch?.[1]),
      assetGuid: readAssetMetaGuid(resolvedPath),
      assetSha256,
      buildId: null,
      idleCueName: cleanYamlString(idleMatch?.[1]),
      houseCueName: cleanYamlString(houseMatch?.[1]),
    },
    pages,
    cues,
  };
}
