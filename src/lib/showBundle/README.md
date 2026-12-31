# Show bundle compiler

Saved Studio show -> `show.json` of a `.kshowbundle`. Rules: `show-bundle-format/SPEC.md`.
No React, Electron, DOM or Node dependencies; reads no files and writes nothing.

```ts
import { compileShow, serializeManifest, createSongEvaluator } from './lib/showBundle';

const { manifest, problems } = compileShow({ show, kohada, audio, exporter });
// manifest is null if any problem has severity 'error'.
if (manifest) write('show.json', serializeManifest(manifest)); // UTF-8, no BOM, no newline translation
```

## Inputs

* `show`: Studio's `ShowData` (only `id`, `title`, `items` are read).
* `kohada.identity`: the manifest's `kohada` block.
* `kohada.pages`: `parseKohadaShowAsset(asset).pages`.
* `kohada.cues`: every `cues[]` entry of the asset with `freezeEffectsOnHitRelease`. The parser
  does not return this, nor the identity fields, so the caller has to extract them.
* `kohada.rendererCueNames`, `rendererFreezeFlags`, `appliedBuildId`, `panelColors`, and `baseline`:
  optional, enable extra checks and drift warnings.
* `audio[itemId]`: facts about the finished 48 kHz PCM16 WAV. The caller decodes, writes and hashes
  it, and guarantees the RIFF layout. Set `error` if that failed.
* `testOnly.allowPlaceholderAudio`: fixtures only.

## Output

* `problems[]`: `{ code, severity, message, location }`. `location` has `itemIndex`, `itemId`,
  `eventIndex` (index in the saved `events` array), `eventId`, `timeMs`, `sectionIndex`, `field`,
  `value`, as applicable. Codes and severities: `problems.ts`.
* `createSongEvaluator(songItem, houseCueName)(t)`: reference state at integer song-local ms.
  `evaluateSongAt(songItem, t, houseCueName)` does one lookup.
* `createShowEvaluator(manifest)(showMs)`: the whole run order, including break lighting by lookup.

## Show hash in the world

The world stores the show hash as a 32-bit integer in which 0 means "no show".
`showHashToInt32(manifest.showHash)` derives it: the first 32 bits (first 8 hex digits) of the text
hash, read as a signed int, with 0 mapped to 1. The Unity side must use the same rule. It is not a
manifest field. Example: the Blood Bag sample hash starting `6081444f` gives `1619084367`.

## Tests

```
node src/lib/showBundle/test/run.mjs
```

Node 24. The Blood Bag tests read the sibling Unity project (read only). `test/types.check.ts` is
checked by `npm run typecheck`.
