# Kohada baked show bundle · version 1 (frozen)

This is the interchange and ShowPlayer field contract. `show.schema.json` (JSON Schema 2020-12) defines structure. The rules here also apply, especially name resolution, timing, hash checks and rejection of sample placeholders. A bundle is a directory named `<anything>.kshowbundle` containing `show.json` and one `audio/<id>.wav` per song. Only Studio reads source events. The editor validates, resolves and builds the arrays once. Each client evaluates immutable local data at the current transport position.

## Manifest and identity

The root is one UTF-8 JSON object without BOM, duplicate member names, unpaired surrogates or non-finite numbers. Field names, strings, enum values and paths are case sensitive. Schema properties are required as listed there. All indices are zero-based.

| Root member | Meaning |
|---|---|
| `formatVersion` | Integer 1 |
| `showId`, `title` | Permanent show ID and display title |
| `showHash` | Lowercase hex SHA-256 of the zeroed manifest described below |
| `exporter` | `name` and `version` strings for the producer |
| `kohada` | Source and renderer identity below |
| `items` | Nonempty run order, in playback order |

`kohada.version` is the string in KohadaLX `Versions/Core.json`. `assetName` is Unity `m_Name`, `assetGuid` the 32 lowercase hex digits from the adjacent .meta, `assetSha256` the lowercase SHA-256 of the entire original .asset byte stream. `buildId` is a signed 32-bit integer when a matching applied build is known, otherwise JSON null. `KohadaShowBuilder.BuildId` hashes built output and kept data. `KohadaShowApply` writes this to `ShowSyncCoordinator.buildId`. The source show asset has no such field. Never substitute a GUID fragment, asset hash or protocol version. `idleCueName` and `houseCueName` are the exact `idleCue` and `houseCue` from this asset.

**Hash procedure.** Emit the root `"showHash"` key and its 64 lowercase hex digits literally, without escapes. Initially set the value to 64 ASCII zeros. Serialize the complete file once, then SHA-256 those exact bytes. Overwrite just those digits with the digest in lowercase hex. A verifier locates that root string token, replaces just its contents with 64 ASCII zeros in the original bytes and recomputes. Never parse and reserialize to verify. Whitespace, line endings, final newline, property order, metadata and unknown fields count. No other bytes are appended. The manifest commits to every WAV and the source asset through their separately verified hashes. Renaming the containing folder does nothing. Reformatting requires rehashing. Preserve bytes in source control. A hash identifies a bundle, with no guarantee that a separately edited scene still matches it.

## Run order and audio

Use permanent IDs matching `^[A-Za-z0-9_-]+$` for show and items. Allocate once and persist in Studio, e.g. a UUID. Keep existing valid IDs through renames, moves, file changes and reordering. Give duplicated items fresh IDs even for repeated tracks. Require item IDs unique across both kinds, also under ASCII case folding for Windows paths. Reject path components unrepresentable on the target filesystem.

Every item has `id`, `kind` (`song` or `break`), `title` and positive `durationMs`. All timeline times are signed 32-bit integer milliseconds relative to that item's zero unless explicitly show-relative. The sum must fit 2,147,483,647. Ranges are half-open. Start of item i is the sum of preceding durations. For a show seek P in [0,total), take the last start ≤ P and subtract it to obtain local t. P = total means ended, silence and master zero. Reject out-of-range seeks. A direct jump bypasses earlier waits.

* A break adds `waitForGo` and `lightingMode`. Round authored duration in seconds to ms, including for manual breaks. A manual break reserves that span on the scrub bar but holds immediately on entry (at the requested local position for direct seeks). GO jumps to the next item. A timed break advances at its end. Wall time spent waiting never changes offsets. A transport advancing across boundaries stops at the first manual break. Breaks are silent. See break lighting below.
* A song adds `audio`, `bpm`, `sections`, `looks`, `hits` and `strobes`. `audio.path` must equal `audio/` + item ID + `.wav` literally. Resolve only inside this bundle. `sampleRate` = 48000 Hz. `channels` = 1 or 2. `sampleCount` counts frames **per channel** (= Unity AudioClip.samples), never interleaved scalar values. `sha256` covers every WAV byte including headers. Require RIFF/WAVE PCM format 1, signed 16-bit little-endian, one data chunk, block alignment 2 × channels and data length sampleCount × block alignment. Reject truncation, wrong rate or channel count, and invalid sizes.
* Decode once through Studio's production decoder with the same audio origin as the timeline. Resample to 48 kHz, preserve decoded leading silence, and add no MP3 delay compensation afterward. Frame 0 is t = 0. Set `durationMs = ceil(sampleCount / 48)`. The final partial ms may end in silence. Seek to frame `48 * t` using integer arithmetic. Keep the imported clip's rate, channels, sample count and origin, with no added padding, looping, downmix or pitch change. Check the decoded duration against the saved duration before shipping.
* Documentation fixture exception only. `audio.placeholder: true` requires null `sampleCount`, `channels` and `sha256`, the intended path/rate and saved duration rounded to ms. The schema accepts this for tooling. Production exports must omit `placeholder` or set it false. **Reject any placeholder before baking**, even if a WAV happens to exist.
* `sections` is an array of `{name,startMs}` in strictly increasing time order for the UI. Empty is legal. The current section is the last start ≤ t or none. No section changes the clocks.

## Compiling Studio events

Compile each song independently from its `items[]` entry, ignoring duplicate editor projections at the root. Input is normalized Studio events, not plan vocabulary. All fields below are numeric unless specified. Round nonnegative seconds by `floor(seconds * 1000 + 0.5)`. Quantize starts **before** sorting. Use ascending (ms, priority, original array index), with these increasing priorities from Studio's `transitionMath.sortShowEvents`.

```text
release 0   bpm 1   fade 2   speed 3   color 4   master 5   mute 6
cue 10      hit 11  accent 12          sync/marker 20
```

At a timestamp, first consider expired half-open intervals inactive. Apply the entire group in that order. Keep one complete `looks` row for each distinct played timestamp, including overlay starts, redundant commands and fade-only groups. Always include zero, folding its events into the initial row. A row lasts until the next start or song end. No extra row is needed for a natural overlay release/end. Drop empty intervals after same-time cancellation. A cue and hit together therefore install the new base underneath the hit. A zero-time release precedes colour even if stored later.

**Initial row.** `startMs=0`, `bpm` = song's initial authored BPM, `speed=1`, `cue={name: idleCueName, page: -1, slot: -1}`, `cueStartMs=0`, `fadeBeats=0`, `colorIndex=11`, `muteMask=0`, `master=0.8`, `white=false`, `whiteStartMs=-1`, `blackout=false`. No hit or strobe. The compiler's modal fade starts at 3. The first row's BPM can differ from song.bpm after a zero-time event. Normalize song and event BPM to the nearest tenth, ties up, within 40–300. Missing event BPM defaults to 128. Require the song rate.

**Resolution.** For a cue take `pages[page].cues[slot].cueId`, for a hit `pages[page].hits[hitIndex].cueId` from Studio's asset parser. These are the asset's panelPages.slots and .hits strings. Resolve against the full `cues[].name` list. Use the exact key, never display text, row category or a cached event label. Store `{name,page,slot}` for tiles, and `name,page,hitIndex` on hits. Hints are page 0–4, slot 0–31 or hitIndex 0–7. Only initial idle allows (-1,-1). The importer resolves every reference by ordinal name equality in `VrslCueShowPlayer.cueNames`, including idle, house and ambient. Never fall back to a hint. An empty slot with a label is still empty.

**State transitions.** Defaults below apply to missing or null fields. Clearing accents means white and blackout false and whiteStartMs = -1. Cutting an overlay at t shortens endMs to t without a new tail. Preserve all state not mentioned.

| Type | Operation at t |
|---|---|
| release | Clear accents, held pads, hits and strobe. Reset muteMask to 0, colorIndex to 11, speed to 1 and modal fade to 3. Preserve base, cueStartMs, captured fadeBeats, master, BPM and integrated clocks. |
| bpm | Change the rate from t onward. Ignore tap count and MIDI burst latency. |
| fade | Set modal fadeIndex (default 3). No change to a previously fired cue. |
| speed | speedIndex 0, 1 (default), 2 selects multiplier 0.5, 1, 2 respectively. |
| color | For colorIndex i (default 11), select 11 if i equals the current chip, otherwise select i. 11 always means off. |
| master | masterValue percent (default 100, range 0–100). Store `floor((percent / 100) * 127 + 0.5) / 127`, matching MIDI CC7. Bootstrap 0.8 is already normalized. |
| mute | XOR muteMask with `1 << muteIndex` (default 0, valid 0–3). A set bit means muted. |
| cue | Resolve page/slot (both default 0). Set cue and cueStartMs=t even on a refire. Capture fadeOverride if specified, else modal. Presets 0,1,2,3 give fadeBeats 0,0.5,8,-1 respectively. -1 delegates to the renderer's baked cue fade. A per-cue override leaves modal unchanged. Clear accents and cut hit. |
| hit | Resolve page/hitIndex (both default 0). On accepted down, clear accents, cut the previous hit and start this hit. Preserve strobe and underlying base. |
| accent | accentIndex 0 (default) WHITE or 1 BLACKOUT toggles that flag, clears the other and cuts any hit. On WHITE activation set whiteStartMs=t, otherwise -1. Leave strobe running. Index 2 starts STROBE if inactive, clearing both flags on accepted start and leaving hit alone. |
| sync, marker | Ignore. No clock reset and no row for these alone. |

Ignore display duration except for hits and strobe. Labels, `color` CSS strings, `fadeMode`, source `fadeBeats`, `delaySpread`, `accentMode`, `value`, lane, section BPM and beatOffset do not drive these commands. Use direct authored times without queue, GO, quantization, page pulses, fade lookahead, scheduler tolerance or TAP jitter. Both App.tsx and App.jsx use the same fade and dispatch semantics. JSX's cursor and excerpt handling do not change full-song event meaning.

**Overlays.** Maintain two separate sorted lists, each disjoint within itself. Hits and strobes may overlap each other. For either, H = clamp(round(duration seconds × 1000),80,4000) ms. Missing, null or zero duration selects 500 ms. Reject negative duration. Treat holds as logical page/pad presses. Ignore another down on the same held pad until t+H or RELEASE ALL, even if the visible hit was cut. Other pads can replace it. Ignore stale ups. Ignore a strobe down during an active burst, without extending it. Strobes contain only `startMs` and `endMs`, ending at start+H, earlier release or song end.

For a hit starting at S, let R=S+H, C be the first cutting time or song end. If C≤R, set `releaseMs=endMs=C`, `tailMs=0`. Otherwise `releaseMs=R`, `tailMs=round(60000 / bpmAt(R))`, `endMs=min(C,R+tailMs)`. Use the new rate for an event exactly at R. Keep the full tail denominator when cut partway. A later BPM change leaves this tail alone. Set `freezeOnRelease` from the resolved cue's `freezeEffectsOnHitRelease` (false when absent). This clamps only panelHitElapsedSeconds. For example the sample's hit at 112300 releases at 112930, uses a 500 ms tail and is cut at 113150.

**Colour table.** Bake the following fixed Studio `COLOR_CHIPS` bytes as RGB divided by 255, without gamma conversion. The fourth component is 1 for an active chip. Off is (1,1,1,0). This pins the palette independently of scene UI edits.

```text
 0 ff0501    1 ff7a1a    2 ffb020    3 21c05a    4 1fc7d8    5 2f6bff
 6 e0169b    7 7a1fe0    8 ffc78c    9 e6f0ff   10 ff6fb5   11 off
```

## Baked runtime layout

These are the exact serialized field names on `ShowPlayer`. Use plain C# arrays of the stated type, never null, zero length when empty. All data below is baked locally, with no network serialization. Network transport, ownership, UI bindings and the renderer reference are separate. Scalars are `int formatVersion`, `string showId`, `string showTitle` (root title), `string showHash`, `int totalDurationMs`, `int idleCueIndex` and `int houseCueIndex`. Indices into renderer.cueNames are local to the applied build. Re-resolve on rebake. Retain source diagnostics in the editor if desired.

### Item arrays (length I = items.length)

| Type | Field names | Values by item i |
|---|---|---|
| string[] | `itemId`, `itemTitle` | Original ID and title |
| int[] | `itemKind` | 0 song, 1 break |
| int[] | `itemStartMs`, `itemDurationMs` | Show-relative prefix sum excluding i, authored/decoded length |
| int[] | `itemSongIndex` | Dense song ordinal in run order, -1 for break |
| AudioClip[] | `itemAudioClip` | Imported song clip, null for break |
| bool[] | `itemWaitForGo` | False for song |
| int[] | `itemBreakLook` | -1 song, 0 release, 1 blackout, 2 ambient, 3 keep |
| int[] | `itemAmbientCueIndex` | Resolved ambientCue.name for ambient, -1 elsewhere |
| int[] | `itemBreakSourceIndex` | For keep, nearest earlier item other than keep, or -1. For other breaks, i. For songs, -1. |
| int[] | `itemBreakBaseIndex` | For breaks, most recent song or ambient up to and including i, or -1. For songs, -1. |

### Song arrays (length S = number of songs)

| Type | Field names | Values by song j |
|---|---|---|
| float[] | `songBpm` | Initial song BPM before zero-time changes |
| int[] | `songSampleCount`, `songChannels` | Frame count and channels, rate is fixed |
| int[] | `songSectionOffset`, `songSectionCount` | Slice of section rows |
| int[] | `songLookOffset`, `songLookCount` | Slice of look rows |
| int[] | `songHitOffset`, `songHitCount` | Slice of hit rows |
| int[] | `songStrobeOffset`, `songStrobeCount` | Slice of strobe rows |

For each family, concatenate rows in dense song order. Offset is the sum of previous counts in that family, including for an empty slice. Count is the JSON list length. An offset is a row index. All arrays within a family have length equal to the sum of its counts. Binary searches stay in [offset, offset+count). Breaks consume no rows. Times below are song-local.

### Flat rows

| Family | Type | Fields | Source / units |
|---|---|---|---|
| Section | int[] | `sectionStartMs` | startMs |
| Section | string[] | `sectionName` | name |
| Look | int[] | `lookStartMs`, `lookCueStartMs`, `lookWhiteStartMs` | Row, base and white origins in ms, -1 for inactive white |
| Look | int[] | `lookCueIndex` | Resolved cue.name |
| Look | float[] | `lookBpm`, `lookSpeed`, `lookFadeBeats`, `lookMaster` | BPM, multiplier, captured beats or -1, normalized master |
| Look | Vector4[] | `lookColorOverride` | Chip conversion above |
| Look | int[] | `lookMuteMask` | Four mute bits |
| Look | bool[] | `lookWhite`, `lookBlackout` | Absolute flags |
| Look | double[] | `lookMusicBeat`, `lookEffectBeat` | Integrated beat counts at row start |
| Look | int[] | `lookSlowMs`, `lookFastMs` | Prior song ms at 0.5× and 2× respectively |
| Hit | int[] | `hitStartMs`, `hitReleaseMs`, `hitEndMs`, `hitTailMs` | Start, release, exclusive end, full decay duration in ms |
| Hit | int[] | `hitCueIndex` | Resolved hit.name |
| Hit | bool[] | `hitFreezeOnRelease` | freezeOnRelease |
| Strobe | int[] | `strobeStartMs`, `strobeEndMs` | Start and exclusive end in ms |

**Importer clock pass.** Use binary64 arithmetic on JSON rates for prefixes. Initialize all four prefix quantities to zero at the first row of each song. For consecutive rows a,b within one song, d = b.startMs − a.startMs, q = d × a.bpm / 60000. Add q to music beat and q × a.speed to effect beat. Add d to slow ms only at speed 0.5, to fast ms only at speed 2. Store the results at b. These durations preserve half-ms optical phase using integer times. Use double intermediates to avoid overflow, and cast to renderer floats only at the boundary. To recover the authored tenths from lookBpm when evaluating q at runtime, use round(10.0 × lookBpm) / 10.0.

## State at time T

Use the transport's current item and integer local t, determined by the authoritative anchor and elapsed server time while running. Pauses freeze t, including strobe and hit time. Re-anchor on resume or seek. To avoid frame-dependent drift, never advance clocks by summing frame deltas. For song j, floorRow below is upper_bound(startMs,t) − 1 in j's slice, returning none before the first start or for an empty slice. The pseudocode uses logical row members for the flat arrays.

```text
clocks(t):
    l = floorRow(looks, t)
    d = t - l.startMs
    q = d * l.bpm / 60000.0
    music = l.musicBeat + q
    effect = l.effectBeat + q * l.speed
    optical = (1.0 * l.startMs + l.fastMs - 0.5 * l.slowMs + d * l.speed) / 1000.0
    return (music, effect, optical)      # progress = music

interval(rows, t):
    r = floorRow(rows, t)
    return r if r exists and t < r.endMs else none

songAt(j, t):
    l = floorRow(looks, t)
    h = interval(hits, t)
    s = interval(strobes, t)
    (p, e, seconds) = clocks(t)
    mode = base
    (root, origin, fade) = (l.cueIndex, l.cueStartMs, l.fadeBeats)
    gain = l.master
    elapsed = -1
    if l.white:
        mode = white
        (root, origin, fade) = (houseCueIndex, l.whiteStartMs, 2)
    if h exists:
        mode = hit
        (root, origin, fade) = (h.cueIndex, h.startMs, 0)
        u = min(t, h.releaseMs) if h.freezeOnRelease else t
        elapsed = (u - h.startMs) / 1000.0
        if t > h.releaseMs:
            gain *= (1 - (t - h.releaseMs) / float(h.tailMs)) ^ 2   # square
    if l.blackout or (s exists and floor((t - s.startMs) / 50) % 2 == 1):
        gain = 0
    (originP, originE, _) = clocks(origin)
    sharedClockEnabled = panelMode = true
    sharedMusicBeat = sharedProgressBeat = panelBeat = p
    sharedEffectBeat = e
    sharedEffectSeconds = seconds
    sharedStrobeSeconds = t / 1000.0
    panelGroupMask = Vector4(bit clear in l.muteMask ? 1 : 0 for bits 0,1,2,3)
    panelColorOverride = l.colorOverride
    panelMaster = gain
    panelWhiteActive = (mode == white)
    panelHitElapsedSeconds = elapsed
    panelFadeOverride = fade
    applyPhrase(item, mode, root, origin, originP, originE)
```

Write those fields on `VrslCueShowPlayer` before the phrase call and its render tick. Manual strobe begins on, alternating every 50 ms (20 switches per second). Blackout wins. Hit replaces the phrase, never mixes the base underneath its tail. On hit end, the base has advanced from its original fire time.

Cache the visible key (item, mode, root, origin). On entry, seek, late join, discontinuity or return from white/hit to base, call `SharedRestorePhrase(root, originP, originE)` once, even on a seek within the same key. Otherwise on a changed key call `SharedFire(root, originP, originE, false)` once. A simultaneous cue and hit needs only the visible phrase. A new base appearing directly out of hit/white uses restore, following Render. For unchanged keys just update fields. Use the original fire clocks, never the current clocks as the origins. Run only one writer to these fields.

### Break lighting by lookup

Breaks hold a fixed pose and never sustain a hit or strobe. Compute both index arrays above in a single importer pass. On a break i, take r = itemBreakSourceIndex[i]. If r is -1 use initial idle. If r is a song, evaluate its last persistent look at durationMs−1, suppress both overlays, keep all persistent settings and freeze those clocks. Otherwise use the following rule for r. Always restore on break entry.

* `ambient` requires a named `ambientCue` tile from page 0 slot 0. Use this base at time zero, master 64/127 (Studio's 50% CC), snap fade and otherwise initial state.
* `release` and `blackout` take the base and master of itemBreakBaseIndex[r]. For a song use the final persistent base with its original phase at durationMs−1. For ambient use the ambient rule. For -1 use initial idle with zero clocks. Apply release clearing rules. For blackout force the gate closed.
* `keep` is already resolved by r, including across consecutive breaks. All break clocks and origins are those of their source. On a following song start fresh.

This defines jumps into breaks even when no prior item has actually played.

## Validation and compatibility

Run the schema plus semantic checks at export and import. Fail before publishing or replacing a bake. Identify the item, timestamp, field and offending value in diagnostics.

* Reject invalid or duplicate IDs, bad paths, missing or unreadable audio, placeholders in production, hash or WAV mismatches, missing required fields, unrecognized enum values, count/offset or duration overflow and nonpositive durations. Validate the hash on original bytes. Do not open arbitrary files named by extensions.
* Reject missing/ambiguous source or renderer cue keys, empty referenced slots, and invalid source indices or overrides. Require every referenced name in the selected show and exactly once in the target cueNames. Check idle/house keys, the ambient tile when used, and hit freeze flags against the chosen source. Confirm that the renderer was built for this source before publishing.
* Reject invalid source times (including negative or non-finite), unsupported event types, duplicate source event IDs where supplied, invalid BPM or non-tenth compiled rates, invalid control values and any event start at or beyond song end before or after quantization. Enforce these checks on input even if another event would overwrite it. Section starts must also be in range. Only overlay holds/tails may extend past the end and are clipped with a warning. Ignore non-playing visual lengths.
* Require strictly increasing starts in each list, zero first look, all starts in [0,durationMs), valid earlier or current row starts for cueStartMs and active whiteStartMs, consistent persistent origins, and no simultaneous white and blackout. Inactive white requires -1. Idle sentinel must match the manifest. A white/blackout row cannot overlap an active hit. Require 0 ≤ startMs < endMs ≤ durationMs for overlays and no same-list overlap. Strobes last ≤4000 ms. Hits satisfy startMs < releaseMs ≤ endMs and hold ≤4000 ms. Require tailMs zero exactly when releaseMs=endMs, otherwise rounded one-beat duration at release and endMs ≤ releaseMs+tailMs.
* Warn about changed Core version, asset name/GUID/hash, known build ID mismatch, relocated hints, stale display labels, changed panel colours or freeze flags, missing build ID evidence, decoded vs authored duration drift over 1 ms, merged sub-ms starts, capped or ignored holds and doubtful BPM. Distinguish source drift (warn and review) from failed name resolution or corrupt bundle (reject). Check the applied scene's build ID when available. Neither a matching GUID nor a matching name detects an edited look. A stale renderer freeze flag warrants review, the bundle flag drives evaluation.
* Readers ignore unknown object properties everywhere after including them in hash verification. Extensions may only be optional metadata with no effect on playback. Reject other formatVersion values. Changing required data, units, hash semantics, ID or cue resolution, event/overlay meaning, timing, audio encoding, enum domains, renderer semantics or the agreed runtime layout requires v2. No guessing defaults for missing required JSON fields.

## Decisions and open questions

1. The target is authored, direct playback with a fresh `ShowSyncCoordinator.Bootstrap` state per song. `ClearTransient` explains why release preserves base and master. `Button` toggles a repeated chip off and makes white/blackout exclusive. `StartHit`, `StartStrobe`, `Hold` and cue commit explain cancellation and duration rules. The fixed palette uses Studio bytes. The live panel samples scene `colorChips[].color` and exact scene colour parity needs an in-world check.
2. `EvaluateClocks`, `Reanchor` and `Render` drive the split clocks. As in the Berlin demo, position determines the clocks. A compact prefix table replaces beat samples. Speed affects optical seconds and effect beat only. Unlike the live desk's independent wall clock, all strobe phases and holds freeze with transport. The beat at release sets tail length, including a four-second automatic release (live StartHit initially schedules that special case using the rate at press). Logical holds ignore lost/reordered MIDI, page locks and duplicate note-off races.
3. `SharedRestorePhrase` selects the current sequence step, sets previous=current and zeros shader fades. It cannot recover an interrupted crossfade's original framebuffer. Seek and join therefore snap to the current phrase with the correct root origins. Continuous changes use normal fades. The lookup contract is deterministic for control fields, not pixel equality during fades. Renderer sequence substeps derive their own effect origin. Native non-hit effects may also consult local level time. Exact visual parity for those effects would need renderer work.
4. V1 targets ordinary named cue output, including `Cue_H25_LaserSwipe`. The separate grid-only laser ceiling path (non-native, auxiliary object present, pad 24), live autopilot/roll and the coordinator's extra `_ParBreath` material writes are outside this field contract. Check the target venue before relying on them. Avoid simultaneous coordinator and baked writes. No Unity editor, network, shader or fixture test is implied.
5. Breaks use deterministic frozen settings to avoid relying on a prior client state. A manual break takes a nominal positive duration despite waiting indefinitely. The transport and GO authorization protocol is separate.

## Reproducing Blood Bag

Run from Studio's root with Node 24, its existing Ajv 8 dependency tree and the sibling Unity project.

```sh
node show-bundle-format/tools/make-sample.mjs --placeholder
node show-bundle-format/tools/check-sample.mjs
```

The fixture uses `shows/show_1798101971626.kshow.json`, the saved run order, with 270670 ms, 12 sections, 120 BPM, 115 events and 78 distinct starts. `shows/Blood_Bag.kplan.json` is a different 269500 ms, 17-section, 140 BPM plan with 162 events, a different source path and different cues. Confirm BPM with the author before production. No tempo was inferred or merged. The first row is idle with cyan selected. At 80 ms the base becomes `K02_RearSilhouette` with 8 beats of fade, 0.5× speed and master 83/127. At 216650 ms Laser Swipe freezes at 0.65 s while its tail decays.

The supplied fixture has **no audio** because ffmpeg was absent from PATH. Omit `--placeholder` to use ffmpeg on PATH with the saved MP3, producing 48 kHz stereo PCM16 and real metadata. Without either input the tool generates the explicit placeholder. Byte reproduction of audio requires the same source and decoder build. The generator reads the existing Studio parser and ordering helper in memory and checks a few synthetic events. It targets this asset's simple scalar YAML and saved show only. It is not a production validator. The separate checker validates structure and hashes, then compares binary lookups with a millisecond replay of this song's seven event types. It does not exercise the Unity renderer.
