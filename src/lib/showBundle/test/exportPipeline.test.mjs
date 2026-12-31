// End-to-end Node 24 test for the show bundle export pipeline:
// - electron/kohadaExportData.ts on the real Unity show asset
// - src/lib/showBundle/ids.ts deterministic ID normalization
// - src/lib/showBundle/wav.ts PCM16 stereo WAV writer (header, samples, mono dup, SHA-256)
// - electron/bundleCore.ts destination safety & atomic directory swap
// - End-to-end compile + Ajv 2020 schema validation on Blood Bag and the owner's project (if present)
// Note: browser OfflineAudioContext.decodeAudioData cannot run in plain Node.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const studio = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const srcBundleUrl = new URL('../', import.meta.url).href;
const electronUrl = new URL('../../../../electron/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    const inKnown =
      context.parentURL?.startsWith(srcBundleUrl) || context.parentURL?.startsWith(electronUrl);
    if (inKnown && specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
      return {
        url: new URL(specifier + '.ts', context.parentURL).href,
        format: 'module-typescript',
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if ((url.startsWith(srcBundleUrl) || url.startsWith(electronUrl)) && url.endsWith('.ts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8')),
      };
    }
    return next(url, context);
  },
});

const bundleMod = await import(srcBundleUrl + 'index.ts');
const { loadKohadaExportData } = await import(electronUrl + 'kohadaExportData.ts');
const bundleCore = await import(electronUrl + 'bundleCore.ts');

const nodeSha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const schema = JSON.parse(readFileSync(resolve(studio, 'show-bundle-format/show.schema.json'), 'utf8'));
const validateSchema = new Ajv2020().compile(schema);

const configPath = resolve(studio, 'config.json');
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
const assetPath =
  config.kohadaAssetPath && existsSync(config.kohadaAssetPath)
    ? config.kohadaAssetPath
    : resolve(studio, '../Unity/2027 Home/Assets/TrobleHall/Troble Hall Band Show.asset');

test('loadKohadaExportData extracts identity, pages, and cues from the Unity asset', () => {
  assert(existsSync(assetPath), `Show asset not found: ${assetPath}`);
  const data = loadKohadaExportData(assetPath);
  assert.equal(data.identity.version, '2.2.0');
  assert.equal(data.identity.assetName, 'Troble Hall Band Show');
  assert.match(data.identity.assetGuid, /^[0-9a-f]{32}$/);
  assert.equal(data.identity.assetSha256, nodeSha(readFileSync(assetPath)));
  assert.equal(data.identity.buildId, null);
  assert.equal(data.identity.idleCueName, 'Cue_EndIdle');
  assert.equal(data.identity.houseCueName, 'Cue_HouseWarm');
  assert.equal(data.pages.length, 5);
  assert.equal(data.pages[0].cues.length, 32);
  assert.equal(data.pages[0].hits.length, 8);
  assert.equal(data.cues.length, 521);
  const laserSwipe = data.cues.find((c) => c.name === 'Cue_H25_LaserSwipe');
  assert(laserSwipe && laserSwipe.freezeEffectsOnHitRelease === true);
});

test('prepareShowForBundle keeps valid IDs verbatim and deterministically normalizes invalid ones', () => {
  const original = {
    id: 'my show/2026',
    title: 'Test',
    items: [
      { id: 'song_123', kind: 'song', title: 'Valid' },
      { id: 'CON', kind: 'song', title: 'Reserved' },
      { id: 'track 01.mp3', kind: 'song', title: 'Spaces' },
      { id: 'song_123', kind: 'song', title: 'Dup Valid' },
    ],
  };
  const snapshot = JSON.stringify(original);
  const a = bundleMod.prepareShowForBundle(original);
  const b = bundleMod.prepareShowForBundle(original);
  assert.equal(JSON.stringify(original), snapshot, 'input show must not be mutated');
  assert.deepEqual(a, b, 'ID derivation must be deterministic');
  assert.match(a.show.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(a.itemIds[0], 'song_123');
  assert.match(a.itemIds[1], /^CON_[0-9a-f]{8}$/);
  assert.match(a.itemIds[2], /^track_01_mp3_[0-9a-f]{8}$/);
  // Duplicate valid ID is kept so compileShow reports ITEM_ID_DUPLICATE.
  assert.equal(a.itemIds[3], 'song_123');
  assert.equal(a.idChanges.length, 3);
});

test('encodePcm16StereoWav writes valid 48 kHz PCM16 stereo WAV headers, samples, mono dup, and SHA-256', async () => {
  // Stereo with clipping and NaN
  const left = new Float32Array([0, 1, -1, 1.5, -1.5, 0.5, -0.5, Number.NaN]);
  const right = new Float32Array([0, -1, 1, 0.25, -0.25, 0, 0.5, -0.5]);
  const wav = await bundleMod.encodePcm16StereoWav(left, right);
  assert.equal(wav.sampleRate, 48000);
  assert.equal(wav.channels, 2);
  assert.equal(wav.sampleCount, 8);
  assert.equal(wav.dataByteLength, 8 * 4);
  assert.equal(wav.wavBytes.byteLength, 44 + 32);
  assert.equal(wav.sha256, nodeSha(wav.wavBytes));

  const view = new DataView(wav.wavBytes.buffer, wav.wavBytes.byteOffset, wav.wavBytes.byteLength);
  const str = (off, len) => Buffer.from(wav.wavBytes.subarray(off, off + len)).toString('ascii');
  assert.equal(str(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 36 + 32);
  assert.equal(str(8, 8), 'WAVEfmt ');
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // stereo
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint32(28, true), 192000);
  assert.equal(view.getUint16(32, true), 4); // blockAlign
  assert.equal(view.getUint16(34, true), 16); // bitsPerSample
  assert.equal(str(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 32);

  // Verify PCM16 sample values (plain rounding + clipping)
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), 0);
  assert.equal(view.getInt16(48, true), 32767);
  assert.equal(view.getInt16(50, true), -32768);
  assert.equal(view.getInt16(52, true), -32768);
  assert.equal(view.getInt16(54, true), 32767);
  assert.equal(view.getInt16(56, true), 32767); // clipped +1.5
  assert.equal(view.getInt16(60, true), -32768); // clipped -1.5
  assert.equal(view.getInt16(72, true), 0); // NaN -> 0

  // Mono source duplicated to stereo
  const mono = new Float32Array([0.5, -0.5, 0.25]);
  const monoWav = await bundleMod.encodePcm16StereoWav(mono, null);
  assert.equal(monoWav.channels, 2);
  assert.equal(monoWav.sampleCount, 3);
  const mv = new DataView(monoWav.wavBytes.buffer, monoWav.wavBytes.byteOffset, monoWav.wavBytes.byteLength);
  for (let i = 0; i < 3; i++) {
    assert.equal(mv.getInt16(44 + i * 4, true), mv.getInt16(44 + i * 4 + 2, true));
  }
  assert.equal(monoWav.sha256, nodeSha(monoWav.wavBytes));
});

test('bundleCore safety checks and atomic directory swap work cleanly', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'kohada-bundle-test-'));
  try {
    const projectDir = join(scratch, 'MyProject');
    const audioDir = join(projectDir, 'audio');
    const exportsDir = join(projectDir, 'exports');
    mkdirSync(audioDir, { recursive: true });
    mkdirSync(exportsDir, { recursive: true });
    writeFileSync(join(projectDir, 'show.kshow.json'), '{}');

    assert.equal(bundleCore.sanitizeBundleName('Mute Massacre #1'), 'Mute Massacre #1.kshowbundle');
    assert.equal(bundleCore.sanitizeBundleName('Bad:Name/Here*'), 'Bad_Name_Here_.kshowbundle');
    assert.equal(
      bundleCore.resolveBundleDestination(exportsDir, 'Show.kshowbundle'),
      join(exportsDir, 'Show.kshowbundle')
    );
    assert.equal(
      bundleCore.resolveBundleDestination(join(exportsDir, 'Existing.kshowbundle'), 'Show.kshowbundle'),
      join(exportsDir, 'Existing.kshowbundle')
    );

    assert.notEqual(bundleCore.checkBundleDestinationSafety(audioDir, [projectDir]), null);
    assert.notEqual(
      bundleCore.checkBundleDestinationSafety(join(audioDir, 'X.kshowbundle'), [projectDir]),
      null
    );
    assert.notEqual(bundleCore.checkBundleDestinationSafety(projectDir, [projectDir]), null);
    assert.equal(
      bundleCore.checkBundleDestinationSafety(join(exportsDir, 'Show.kshowbundle'), [projectDir]),
      null
    );

    // Atomic create + replace
    const dest = join(exportsDir, 'Show.kshowbundle');
    const tmp1 = join(exportsDir, '.Show.tmp-1');
    mkdirSync(join(tmp1, 'audio'), { recursive: true });
    writeFileSync(join(tmp1, 'show.json'), '{"v":1}\n');
    await bundleCore.swapDirectoryIntoPlace(tmp1, dest);
    assert.equal(readFileSync(join(dest, 'show.json'), 'utf8'), '{"v":1}\n');
    assert.equal(existsSync(tmp1), false);

    const tmp2 = join(exportsDir, '.Show.tmp-2');
    mkdirSync(join(tmp2, 'audio'), { recursive: true });
    writeFileSync(join(tmp2, 'show.json'), '{"v":2}\n');
    await bundleCore.swapDirectoryIntoPlace(tmp2, dest);
    assert.equal(readFileSync(join(dest, 'show.json'), 'utf8'), '{"v":2}\n');
    assert.equal(existsSync(tmp2), false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('Blood Bag compiles end-to-end with loadKohadaExportData and passes schema validation', async () => {
  const kohada = loadKohadaExportData(assetPath);
  const show = JSON.parse(readFileSync(resolve(studio, 'shows/show_1798101971626.kshow.json'), 'utf8'));
  const prepared = bundleMod.prepareShowForBundle(show);
  assert.equal(prepared.idChanges.length, 0);

  // 1. Reproduce frozen sample byte-for-byte with placeholder audio
  const songId = prepared.show.items[0].id;
  const placeholderRes = bundleMod.compileShow({
    show: prepared.show,
    kohada,
    audio: {
      [songId]: {
        path: `audio/${songId}.wav`,
        sampleRate: 48000,
        sampleCount: null,
        channels: null,
        sha256: null,
        placeholder: true,
      },
    },
    exporter: { name: 'Kohada Show Studio sample generator', version: '1.0.0' },
    testOnly: { allowPlaceholderAudio: true },
  });
  assert.deepEqual(placeholderRes.problems.filter((p) => p.severity === 'error'), []);
  const sampleBytes = readFileSync(
    resolve(studio, 'show-bundle-format/samples/BloodBag.kshowbundle/show.json')
  );
  assert(
    Buffer.from(bundleMod.serializeManifest(placeholderRes.manifest), 'utf8').equals(sampleBytes),
    'loadKohadaExportData + compileShow must match frozen Blood Bag sample byte-for-byte'
  );

  // 2. Non-placeholder real-format compile + Ajv 2020 schema validation + hash check
  const sampleCount = Math.round(prepared.show.items[0].duration * 48000);
  const syntheticWav = await bundleMod.encodePcm16StereoWav(new Float32Array(16), null);
  const realRes = bundleMod.compileShow({
    show: prepared.show,
    kohada,
    audio: {
      [songId]: {
        path: `audio/${songId}.wav`,
        sampleRate: 48000,
        sampleCount,
        channels: 2,
        sha256: syntheticWav.sha256,
        dataByteLength: sampleCount * 4,
      },
    },
    exporter: { name: 'Kohada Show Studio', version: '0.0.1' },
  });
  assert.deepEqual(realRes.problems.filter((p) => p.severity === 'error'), []);
  assert(validateSchema(realRes.manifest), JSON.stringify(validateSchema.errors));
  const text = bundleMod.serializeManifest(realRes.manifest);
  assert.equal(
    nodeSha(text.replace(realRes.manifest.showHash, '0'.repeat(64))),
    realRes.manifest.showHash
  );
  assert.notEqual(bundleMod.showHashToInt32(realRes.manifest.showHash), 0);
});

test('Owner current project (if present in config.json) compiles end-to-end and passes schema validation', () => {
  const firstProject = Array.isArray(config.projects) ? config.projects[0] : null;
  if (!firstProject?.dir || !existsSync(join(firstProject.dir, 'show.kshow.json'))) {
    console.log('Owner project not found in config.json, skipping');
    return;
  }
  const kohada = loadKohadaExportData(assetPath);
  const show = JSON.parse(readFileSync(join(firstProject.dir, 'show.kshow.json'), 'utf8'));
  const prepared = bundleMod.prepareShowForBundle(show);
  const audio = {};
  for (const item of prepared.show.items) {
    if (item.kind !== 'song') continue;
    const sampleCount = Math.max(1, Math.round(item.duration * 48000));
    audio[item.id] = {
      path: `audio/${item.id}.wav`,
      sampleRate: 48000,
      sampleCount,
      channels: 2,
      sha256: 'a'.repeat(64),
      dataByteLength: sampleCount * 4,
    };
  }
  const result = bundleMod.compileShow({
    show: prepared.show,
    kohada,
    audio,
    exporter: { name: 'Kohada Show Studio', version: '0.0.1' },
  });
  const errors = result.problems.filter((p) => p.severity === 'error');
  const warnings = result.problems.filter((p) => p.severity === 'warning');
  const warnCounts = {};
  for (const w of warnings) warnCounts[w.code] = (warnCounts[w.code] ?? 0) + 1;
  console.log(
    `Owner project "${show.title}": ${prepared.show.items.length} items, ${errors.length} errors, ${warnings.length} warnings`,
    warnCounts
  );
  if (errors.length) {
    for (const e of errors) console.log('  ERROR:', e.code, e.message);
  }
  if (result.manifest) {
    assert(validateSchema(result.manifest), JSON.stringify(validateSchema.errors));
    const text = bundleMod.serializeManifest(result.manifest);
    assert.equal(
      nodeSha(text.replace(result.manifest.showHash, '0'.repeat(64))),
      result.manifest.showHash
    );
    console.log(
      `Owner project manifest valid! showHash=${result.manifest.showHash} int32=${bundleMod.showHashToInt32(result.manifest.showHash)}`
    );
  }
});
