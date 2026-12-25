#!/usr/bin/env node
// Prints a compact catalog of all available cues and HIT pads from the active KohadaShow Unity .asset.
// Usage: node dump_kohada_catalog.cjs [optionalPathToAsset]

const fs = require('fs');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const { parseKohadaShowAsset } = require(path.join(APP_ROOT, 'electron', 'kohadaParser.cjs'));
const CONFIG_PATH = path.join(APP_ROOT, 'config.json');
const DEFAULT_ASSET =
  'D:\\VRChat Projects\\Unity\\2027 Home\\Assets\\KHDakaKohada\\KohadaLX\\Core\\Presets\\KohadaLX_PresetShow.asset';

function resolveAssetPath() {
  if (process.argv[2] && fs.existsSync(process.argv[2])) {
    return process.argv[2];
  }
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)) {
        return cfg.kohadaAssetPath;
      }
    }
  } catch {}
  return DEFAULT_ASSET;
}

const assetPath = resolveAssetPath();
if (!fs.existsSync(assetPath)) {
  console.error(`Kohada asset not found at: ${assetPath}`);
  console.error('Pass an explicit .asset path or use generic page 0..3 / slot 0..31 indices.');
  process.exit(1);
}

const parsed = parseKohadaShowAsset(assetPath);
console.log(`Kohada Show: ${parsed.showName} (${parsed.pages.length} pages)`);
console.log(`Asset: ${parsed.sourcePath}`);

for (const page of parsed.pages) {
  console.log(`\n=== Page ${page.index} (${page.name}) ===`);
  for (const cat of ['AMBIENT', 'BUILD', 'DROP', 'GROOVE']) {
    const items = page.cues
      .filter((c) => !c.empty && c.category === cat)
      .map((c) => `[${c.slot}] ${c.name} (${c.fadeBeats}bt)`);
    if (items.length) {
      console.log(`  ${cat.padEnd(7)}: ${items.join(' | ')}`);
    }
  }
  const hits = page.hits
    .filter((h) => !h.empty)
    .map((h) => `[${h.index}] ${h.name}`);
  if (hits.length) {
    console.log(`  HITS   : ${hits.join(' | ')}`);
  }
}
