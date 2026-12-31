---
name: kohada-song-show-generator
description: >-
  Analyze an MP3/audio song and generate a complete, importable Kohada Show Studio
  lighting plan (.kplan.json) with song sections, BPM, Kohada LX cues, holdable HIT pads,
  stage accents (WHITE, BLACKOUT, STROBE), color overrides, FX (fade SNAP/FAST/SLOW, speed,
  Grand Master), and timing markers. Use whenever the user provides a song/MP3 and asks to
  generate sections, cues, accents, colors, or a lighting show for Kohada Show Studio.
---

# Kohada Song Show Generator

Generate a musically choreographed, import-ready **Kohada Show Plan (`.kplan.json`)** from any supplied `.mp3`, `.wav`, `.ogg`, `.flac`, or `.m4a` audio file.

## Workflow

### 1. Listen to the Full Song
Use `read_file` with `AudioOptions` on the supplied audio file to listen to the actual music.
- Default audio window is 5 minutes (`0` to `300000` ms). If the track is longer than 5 minutes, read additional windows (`StartTime: 300000`, etc.) so you hear the entire song from `0:00` to the final fade-out.
- As you listen, note:
  - Exact section boundaries (`Intro`, `Verse 1`, `Pre-Chorus / Build`, `Chorus / Drop`, `Breakdown`, `Bridge`, `Final Chorus`, `Outro`) to ~0.1–0.5s accuracy.
  - Estimated **BPM** (tempo) and feel (half-time vs. double-time).
  - Exact timestamps of **impacts**, **snare/kick hits**, **risers**, **false drops / silences**, **breakdowns**, and **final slam / blackout moments**.
  - Overall **mood & color arc** (e.g., cool blue/cyan intro → amber/magenta build → red/white drop → teal/purple breakdown → full-spectrum finale).

### 2. Inspect the Active Kohada LX Cue Catalog
Run the catalog helper script so every cue and HIT pad you pick exists in the user's actual Kohada LX Unity `.asset`:

```powershell
node ".agents/skills/kohada-song-show-generator/scripts/dump_kohada_catalog.cjs"
```

Pass a custom `.asset` path as the first argument if the user specifies a different Kohada show asset.
- Every cue has `(page, slot, category, name, fadeBeats)` across every page of the asset (`AMBIENT`, `BUILD`, `DROP`, `GROOVE`).
- Every page has 8 holdable **HIT pads** (`page, hitIndex, name`).
- Always prefer picking cues from the actual catalog (including both `page`/`slot` and `cueName`) so Show Studio resolves exact sprites and `fadeBeats`.

### 3. Choreograph the Lighting Plan
Consult [plan_schema.md](./references/plan_schema.md) for the exact `.kplan.json` schema, color chip indices, accents, fade/speed presets, and choreography rules.

Design principles for a great Kohada LX show:
- **Section Coverage**: Cover `0:00` through the end of the track with contiguous, descriptive sections (`name`, `start`, `end`, `color`).
- **Category-Matched Cues**:
  - `AMBIENT` row (slots 0–7) for intros, quiet verses, breakdowns, bridges, outros.
  - `BUILD` row (slots 8–15) for pre-choruses, risers, tension ramps.
  - `DROP` row (slots 16–23) for choruses, heavy drops, climaxes.
  - `GROOVE` row (slots 24–31) for rhythmic verses, post-chorus grooves, driving riffs.
  - Rotate across pages and slots so the show feels dynamic rather than repeating 2 cues.
- **Instant Reactions on Drops & Breakdowns**:
  - Place a `fade` event (`"fade": "snap"`) **0.03s before** any sudden drop, slam, or sharp breakdown cue so Kohada LX snaps instantaneously instead of slow-fading across 4 beats.
  - Restore `"fade": "default"` (or `"fast"` / `"slow"`) `0.03s` before the next smooth section transition.
- **HIT Pads & Accents**:
  - Use holdable `hit` events (`duration: 0.35`–`1.5s`) on major snare slams, riser peaks, and impact accents.
  - Use `accent: "strobe"` (`duration: 0.5`–`2.0s`) sparingly at peak riser climaxes or breakdown slams.
  - Use `accent: "blackout"` for dramatic silence/false-drop cuts (remember `blackout` is a **toggle** — the next `cue`, `hit` or `release` turns it off; a second `blackout` turns it off too, but only if nothing has done so already).
- **Color Storytelling**:
  - Use `color` events (`colorName` from the 11 Kohada chips, plus `"Color OFF"` to return to each cue's native palette) to give each section a distinct visual identity.
- **Speed & Grand Master Dynamics**:
  - Use `speed: "0.5x"` on half-time breakdowns, `"1.0x"` on normal grooves, `"2.0x"` on high-energy drops/double-time sections.
  - Use `master` (e.g., `65`–`80%` in quiet intros/bridges, `100%` on drops, `0%` on final fade-out) for dynamic contrast.
  - End the show cleanly (e.g., `release` or `master: 0` / quiet ambient cue).
- **Audio Path**: Set `"audioPath"` to the absolute path of the user's MP3 and `"audioName"` to its filename so clicking **Import Plan** in Kohada Show Studio automatically loads the song waveform AND the entire lighting show in one click.

### 4. Export the `.kplan.json` File
Write the plan JSON to `shows/<SafeSongTitle>.kplan.json` (or the user's requested output path).

### 5. Validate the Generated Plan
Run the validation script before finishing:

```powershell
node ".agents/skills/kohada-song-show-generator/scripts/validate_plan.cjs" "shows/<SafeSongTitle>.kplan.json"
```

Fix any errors or warnings (invalid cue names, unclosed `blackout` toggles, out-of-range timestamps, missing SNAP pre-rolls, etc.) and re-run until validation passes cleanly.

### 6. Hand Off to the User
Provide:
- Clickable link to the exported `.kplan.json` file.
- A concise summary table of the sections, BPM, event counts (cues, HITs, accents, colors, FX), and color arc.
- Quick import note: click **Import Plan** in the Kohada Show Studio topbar (or **Plan** in the Timeline Editor toolbar) and select the `.kplan.json` file.
