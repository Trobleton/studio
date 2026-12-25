# Kohada Show Studio (GPUI)

A standalone, GPU-accelerated Windows desktop DAW-style lighting show programmer and one-click live MIDI launcher built with **Rust + GPUI** for **Kohada LX** stage lighting in **VRChat**.

Import any song, break it into sections, schedule your Kohada LX cues, HIT pads, color overrides, Metal Macros, and FX onto multi-track lanes with real in-game `CueDiagramAtlas.png` stage previews, and launch full shows at the click of a button.

---

## Features

- **Native GPU-Accelerated UI (GPUI + Direct3D 11):** Instant startup, low memory footprint, and 120 FPS rendering with 11 studio color themes.
- **Kohada LX Asset Integration:** Loads your Unity `KohadaShow` `.asset` directly, extracting all pages × 32 cues, 8 HIT pads per page, and cropping the exact in-game `CueDiagramAtlas.png` light preview sprites.
- **Live Stage Preview Monitor:** Preview any cue on hover in the palette, or watch the live stage look update as you scrub or play your song (including HIT pad holds, Color Override tints, Grand Master dimming, WHITE, BLACKOUT, and STROBE).
- **Song Import & Section Breakdown:** Native Symphonia + Rodio audio decoding & playback (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`) with waveform rendering, automatic BPM & section detection, and **External Section Import** (`.sections.json`, Audacity `.txt`, DAW `.csv`, or `MM:SS - MM:SS` timestamps).
- **DAW-Style Multi-Track Timeline:**
  - Dedicated lanes for **Main Cues**, **HITs & Accents**, **Color Overrides**, and **FX & Master**.
  - Beat/Bar grid snapping, live audio mute, one-click **Auto-Plan**, **Metal Macros**, **Cue Sheet**, and **Preflight Safety Validator** with one-click Auto-Fix.
  - Keyboard shortcuts: `Space` (Play/Pause), `Ctrl+C`/`Ctrl+V`/`Ctrl+D`, `S` (Snap to Playhead), `Delete`/`Backspace`, `Ctrl+S` (Save).
- **One-Click Show Launcher, Setlists & Exports:** Save programmed shows to `shows/` (100% compatible with `.kshow.json` and `.kplan.json`), build multi-song setlists in `setlists/`, and export Standard MIDI Files (`.mid`).
- **Built-in Kohada LX MIDI Learn Wizard:** Native Windows MIDI output (`midir`) to pair every Kohada LX tile, HIT pad, color chip, accent, and Grand Master CC fader in VRChat.

---

## Getting Started (Windows)

### Prerequisites
- **Rust** (`rustup`)
- **loopMIDI** (free virtual MIDI port driver for Windows) to route MIDI from Kohada Show Studio into VRChat or Unity Play Mode.

### Build & Launch
```powershell
cargo run --release
```

Or double-click **`Launch Kohada Show Studio.bat`** after building.

---

## Connecting to Kohada LX

1. Open **loopMIDI** on Windows and create a new port named `KohadaLX`.
2. In **Kohada Show Studio**, select `KohadaLX` in the top-right MIDI Output selector.
3. In Steam, right-click **VRChat → Properties → Launch Options** and add:
   ```text
   --midi=KohadaLX
   ```
4. Claim the operator console on the in-world Kohada LX Cue Panel, open **MIDI LEARN**, and use the **MIDI & Setup** tab in Kohada Show Studio to pair controls.
