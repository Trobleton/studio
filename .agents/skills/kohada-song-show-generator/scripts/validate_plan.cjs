#!/usr/bin/env node
// Validates a generated Kohada Show Plan (.kplan.json) before importing into Kohada Show Studio.
// Usage: node validate_plan.cjs <path-to-plan.kplan.json> [optionalPathToAsset]

const fs = require('fs');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const { parseKohadaShowAsset } = require('./load_parser.cjs');
const CONFIG_PATH = path.join(APP_ROOT, 'config.json');
const DEFAULT_ASSET =
  'D:\\VRChat Projects\\Unity\\2027 Home\\Assets\\KHDakaKohada\\KohadaLX\\Core\\Presets\\KohadaLX_PresetShow.asset';

const VALID_TYPES = new Set([
  'cue',
  'hit',
  'accent',
  'color',
  'fade',
  'speed',
  'bpm',
  'master',
  'mute',
  'release',
]);

function parseTime(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}

function norm(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sendOrder(e) {
  return { release: 0, cue: 1, hit: 2, accent: 3 }[norm(e?.type)] ?? 1;
}

function loadCatalog(explicitAsset) {
  let assetPath = explicitAsset;
  if (!assetPath) {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        if (cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)) {
          assetPath = cfg.kohadaAssetPath;
        }
      }
    } catch {}
  }
  if (!assetPath && fs.existsSync(DEFAULT_ASSET)) assetPath = DEFAULT_ASSET;
  if (!assetPath || !fs.existsSync(assetPath)) return null;
  try {
    return parseKohadaShowAsset(assetPath);
  } catch {
    return null;
  }
}

const planPath = process.argv[2];
if (!planPath) {
  console.error('Usage: node validate_plan.cjs <path-to-plan.kplan.json> [assetPath]');
  process.exit(1);
}

if (!fs.existsSync(planPath)) {
  console.error(`Plan file not found: ${planPath}`);
  process.exit(1);
}

let plan;
try {
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
} catch (err) {
  console.error(`Invalid JSON: ${err.message}`);
  process.exit(1);
}

const errors = [];
const warnings = [];
const catalog = loadCatalog(process.argv[3]);

const lastPage = Math.max(4, catalog?.pages.length ?? 0) - 1;
const cueNames = new Set();
const hitNames = new Set();
if (catalog) {
  for (const p of catalog.pages) {
    for (const c of p.cues) if (!c.empty) cueNames.add(norm(c.name));
    for (const h of p.hits) if (!h.empty) hitNames.add(norm(h.name));
  }
}

if (!plan.title) warnings.push('Missing "title" field.');
if (!plan.bpm || plan.bpm < 40 || plan.bpm > 240) warnings.push(`Unusual or missing BPM: ${plan.bpm}`);
if (plan.audioPath && !fs.existsSync(plan.audioPath)) {
  warnings.push(`audioPath does not exist on disk: ${plan.audioPath}`);
}

// Validate sections
const sections = Array.isArray(plan.sections) ? plan.sections : [];
if (sections.length === 0) {
  errors.push('Plan must include a non-empty "sections" array.');
} else {
  let prevEnd = -1;
  sections.forEach((s, i) => {
    const start = parseTime(s.start);
    const end = s.end != null ? parseTime(s.end) : null;
    if (!Number.isFinite(start) || start < 0) {
      errors.push(`Section[${i}] ("${s.name}") has invalid start: ${s.start}`);
    }
    if (end != null && (!Number.isFinite(end) || end <= start)) {
      errors.push(`Section[${i}] ("${s.name}") has invalid end (${s.end}) <= start (${s.start})`);
    }
    if (prevEnd > 0 && Number.isFinite(start) && start < prevEnd - 0.05) {
      warnings.push(`Section[${i}] ("${s.name}") overlaps previous section (${start} < ${prevEnd})`);
    }
    if (end != null) prevEnd = end;
  });
}

// Validate events
const events = Array.isArray(plan.events) ? plan.events : [];
if (events.length === 0) {
  warnings.push('Plan has no "events" (only sections).');
}

const counts = {};
let blackoutOn = false;
let whiteOn = false;

const sortedEvents = events
  .map((e, idx) => ({ e, idx, t: parseTime(e?.time ?? e?.start) }))
  .sort((a, b) => (a.t || 0) - (b.t || 0) || sendOrder(a.e) - sendOrder(b.e));

for (const { e, idx, t } of sortedEvents) {
  if (!e || typeof e !== 'object') {
    errors.push(`Event[${idx}] is not an object.`);
    continue;
  }
  const type = norm(e.type);
  if (!VALID_TYPES.has(type)) {
    errors.push(`Event[${idx}] has unsupported type: "${e.type}"`);
    continue;
  }
  if (!Number.isFinite(t) || t < 0) {
    errors.push(`Event[${idx}] (${type}) has invalid time: ${e.time}`);
    continue;
  }
  counts[type] = (counts[type] || 0) + 1;

  // A cue or HIT switches WHITE and BLACKOUT off, as it does in the app.
  if (type === 'cue' || type === 'hit') {
    blackoutOn = false;
    whiteOn = false;
  }

  if (type === 'cue') {
    if (e.page != null && (e.page < 0 || e.page > lastPage)) {
      errors.push(`Event[${idx}] cue has out-of-range page: ${e.page}`);
    }
    if (e.slot != null && (e.slot < 0 || e.slot > 31)) {
      errors.push(`Event[${idx}] cue has out-of-range slot: ${e.slot}`);
    }
    if (catalog && e.cueName && !cueNames.has(norm(e.cueName))) {
      warnings.push(`Event[${idx}] cueName "${e.cueName}" not found in active Kohada asset.`);
    }
  } else if (type === 'hit') {
    if (e.page != null && (e.page < 0 || e.page > lastPage)) {
      errors.push(`Event[${idx}] hit has out-of-range page: ${e.page}`);
    }
    if (e.hitIndex != null && (e.hitIndex < 0 || e.hitIndex > 7)) {
      errors.push(`Event[${idx}] hit has out-of-range hitIndex: ${e.hitIndex}`);
    }
    if (catalog && e.hitName && !hitNames.has(norm(e.hitName))) {
      warnings.push(`Event[${idx}] hitName "${e.hitName}" not found in active Kohada asset.`);
    }
  } else if (type === 'accent') {
    const accKey = norm(e.accent || e.label);
    const idxVal = e.accentIndex ?? (accKey.includes('white') || accKey.includes('house') ? 0 : accKey.includes('black') ? 1 : 2);
    if (idxVal === 0) {
      whiteOn = !whiteOn;
      if (whiteOn) blackoutOn = false;
    } else if (idxVal === 1) {
      blackoutOn = !blackoutOn;
      if (blackoutOn) whiteOn = false;
    }
  } else if (type === 'release') {
    blackoutOn = false;
    whiteOn = false;
  }
}

if (blackoutOn) {
  warnings.push('BLACKOUT toggle is left ON at the end of the show (add a second blackout toggle or release event if unintended).');
}
if (whiteOn) {
  warnings.push('WHITE (House) toggle is left ON at the end of the show (add a second white toggle or release event if unintended).');
}

console.log(`Plan: ${plan.title || path.basename(planPath)}`);
console.log(`BPM: ${plan.bpm || 'unspecified'} | Sections: ${sections.length} | Events: ${events.length} | Markers: ${(plan.markers || []).length}`);
console.log('Event Breakdown:', JSON.stringify(counts));

if (warnings.length) {
  console.log(`\nWarnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  [WARN] ${w}`);
}
if (errors.length) {
  console.log(`\nErrors (${errors.length}):`);
  for (const e of errors) console.log(`  [ERR]  ${e}`);
  process.exit(1);
}
console.log('\nValidation PASSED.');
