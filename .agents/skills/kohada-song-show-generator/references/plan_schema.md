# Kohada Show Plan Schema (`.kplan.json`)

Kohada Show Studio imports `.kplan.json` files via `src/lib/showPlanImporter.ts`.

## Top-Level Structure

```json
{
  "format": "kohada-show-plan",
  "version": 1,
  "title": "Song Title",
  "audioPath": "D:\\Music\\Song Title.mp3",
  "audioName": "Song Title.mp3",
  "bpm": 140,
  "duration": 215.4,
  "sections": [
    { "name": "Ambient Intro", "start": 0, "end": 16.5, "color": "#38bdf8" }
  ],
  "markers": [
    { "time": 48.2, "label": "Drop 1 Impact" }
  ],
  "events": []
}
```

- `start`, `end`, and `time` accept either numbers in seconds (`48.2`) or strings (`"0:48.2"`). Seconds with 2–3 decimal places are recommended for precision.
- `audioPath` (optional but strongly recommended): absolute path to the MP3/WAV file so Show Studio auto-loads the audio when importing the plan.

---

## Event Types

### 1. `cue` (Main 32-Tile Looks)
```json
{
  "type": "cue",
  "time": 16.5,
  "page": 0,
  "slot": 1,
  "cueName": "BLUE ALCOVE",
  "duration": 2.0
}
```
- `page`: from `0`, one per page in the asset (at least `0..3`; the catalog script lists them).
- `slot`: `0..31` (0–7 `AMBIENT`, 8–15 `BUILD`, 16–23 `DROP`, 24–31 `GROOVE`).
- `cueName` or `cueId`: resolved automatically against the user's loaded `KohadaShow` `.asset` if provided.

### 2. `hit` (Holdable HIT Pads)
```json
{
  "type": "hit",
  "time": 48.2,
  "duration": 0.9,
  "page": 0,
  "hitIndex": 3,
  "hitName": "LASER STRIKE"
}
```
- `page`: as for cues. `hitIndex`: `0..7`.
- `duration`: hold time in seconds (typically `0.35`–`1.5`).

### 3. `accent` (Stage Accents)
```json
{ "type": "accent", "time": 47.0, "duration": 1.1, "accent": "strobe" }
```
Valid `accent` values (`accentIndex`):
- `"white"` (`0`) — **TOGGLE** (House White). Fire again, or any later `cue`, `hit` or `release` turns it off.
- `"blackout"` (`1`) — **TOGGLE** (Blackout). Fire again, or any later `cue`, `hit` or `release` turns it off.
- `"strobe"` (`2`) — **HOLD** (Strobe held for `duration` seconds).

### 4. `color` (Color Override Chips)
```json
{ "type": "color", "time": 48.2, "colorName": "Red" }
```
Valid `colorName` values (`colorIndex`):
| Index | Name | Hex |
| :---: | :--- | :--- |
| 0 | `Red` | `#ff0501` |
| 1 | `Orange` | `#ff7a1a` |
| 2 | `Amber` | `#ffb020` |
| 3 | `Green` | `#21c05a` |
| 4 | `Cyan` | `#1fc7d8` |
| 5 | `Blue` | `#2f6bff` |
| 6 | `Magenta` | `#e0169b` |
| 7 | `Purple` | `#7a1fe0` |
| 8 | `Warm White` | `#ffc78c` |
| 9 | `Cool White` | `#e6f0ff` |
| 10 | `Pink` | `#ff6fb5` |
| 11 | `Color OFF` | `#64748b` (restores cue's native colors) |

### 5. `fade` (Fade Override)
```json
{ "type": "fade", "time": 48.17, "fade": "snap" }
```
Valid `fade` values (`fadeIndex`):
- `"snap"` (`0`) — Instant 0-beat snap (place `0.03s` before the target cue!)
- `"fast"` (`1`) — Fast 0.5-beat fade
- `"slow"` (`2`) — Slow 8-beat fade
- `"default"` (`3`) — Cue Default fade

### 6. `speed` (Effect Speed Multiplier)
```json
{ "type": "speed", "time": 48.2, "speed": "2.0x" }
```
Valid `speed` values (`speedIndex`): `"0.5x"` (`0`), `"1.0x"` (`1`), `"2.0x"` (`2`).

### 7. `master` (Grand Master Dimmer)
```json
{ "type": "master", "time": 0, "masterValue": 75 }
```
- `masterValue`: `0..100` (percentage).

### 8. `mute` (Group Mutes — Toggle)
```json
{ "type": "mute", "time": 92.0, "muteIndex": 0 }
```
- `muteIndex`: `0..3` (Mute Grp 1–4). Toggle control; fire again or `release` to unmute.

### 9. `release` (Release All Overrides)
```json
{ "type": "release", "time": 214.0 }
```
Clears active Color Override, Group Mutes, Accents (White/Blackout), Fade Override, and Speed Override.

### 10. `bpm` (Tempo Change)
```json
{ "type": "bpm", "time": 204.5, "bpm": 115 }
```
- `bpm`: `40..300`. Only for a song whose tempo changes partway; set the opening tempo in the top-level `bpm`.
