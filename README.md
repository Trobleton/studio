# Kohada Show Studio

A standalone Windows desktop DAW-style lighting show programmer and one-click live MIDI launcher built for **Kohada LX** stage lighting in **VRChat**.

Import any song, break it into sections, drag and drop your Kohada LX cues, HIT pads, color overrides, and FX onto custom tracks with real in-game light previews, and launch full shows at the click of a button.

---

## Features

- **Kohada LX Asset Integration:** Loads your Unity `KohadaShow` `.asset` directly, extracting all 4 pages × 32 cues, 8 HIT pads per page, and the exact in-game `CueDiagramAtlas.png` light preview diagrams.
- **Live Stage Preview Monitor:** Preview any cue on hover in the palette, or watch the live stage look update as you scrub or play your song (including HIT pad holds, Color Override tints, Grand Master dimming, WHITE, BLACKOUT, and STROBE).
- **Song Import & Section Breakdown:** Import `.mp3`, `.wav`, `.ogg`, `.flac`, or `.m4a` tracks with waveform rendering, automatic BPM & section detection, manual splitting/resizing, and **External Section Import** (plain `MM:SS` timestamps, `.sections.json`, Audacity `.txt` label tracks, or DAW `.csv`).
- **DAW-Style Multi-Track Timeline:**
  - Add, rename, and delete custom tracks; drag and drop items freely across tracks.
  - Copy (`Ctrl+C`), Paste at playhead (`Ctrl+V`), Duplicate (`Ctrl+D`), and Snap to Cursor (`S` + magnetic playhead snapping).
  - Beat/Bar grid snapping, live audio volume + mute control, and one-click **Auto-Plan**.
- **Organized Palette:** Sort cues **By Group (All Pages)** (`AMBIENT`, `BUILD`, `DROP`, `GROOVE`), **By Page (1–4)**, or **A → Z**, with dedicated **HITs**, **Colors**, and separated **FX** sections (**Fade**, **Speed**, **Master**, **Mute**, **Release**).
- **One-Click Show Launcher & Exports:** Save programmed shows to your Show Launcher library for instant live playback with emergency stage controls, or export portable `.kshow.json` bundles and Standard MIDI Files (`.mid`).
- **Built-in Kohada LX MIDI Learn Wizard:** Bind every Kohada LX tile, HIT pad, color chip, accent, and Grand Master fader in VRChat with single clicks.

---

## Getting Started (Windows)

### Prerequisites
- **Node.js 18+** (includes `npm`)
- **loopMIDI** (free virtual MIDI port driver for Windows) to route MIDI from Kohada Show Studio into VRChat or Unity Play Mode.

### Installation & Launch
```powershell
git clone https://github.com/Trobleton/studio.git
cd studio
npm install
node node_modules/electron/install.js
npm run build
npm start
```

Or double-click **`Launch Kohada Show Studio.bat`** after installing dependencies.

---

## Connecting to Kohada LX

### 1. Create a Virtual MIDI Port
1. Open **loopMIDI** on Windows and create a new port named `KohadaLX`.
2. In **Kohada Show Studio**, select `KohadaLX` in the top-right MIDI Output dropdown.

### 2. Connect to VRChat (Live)
1. In Steam, right-click **VRChat → Properties → Launch Options** and add:
   ```text
   --midi=KohadaLX
   ```
2. Launch VRChat, claim the operator console on the in-world Kohada LX Cue Panel, open **MIDI LEARN**, and use the **MIDI & Kohada Setup → MIDI Learn Wizard** tab in Kohada Show Studio to bind your controls.
3. Click **SAVE** on the in-world Kohada LX panel to persist your bindings to your VRChat account.

### 3. Testing in Unity Play Mode (ClientSim)
You can also test the live MIDI connection without launching VRChat:
1. Ensure **loopMIDI** is running with your `KohadaLX` port.
2. In Unity, open **`VRChat SDK → Utilities → Midi`**, type `KohadaLX` into **Device Name**, and press Enter.
3. Enter Play Mode, claim the Kohada LX Cue Panel, and bind/audition lights live from Kohada Show Studio.

---

## Importing External Song Sections

Click **Sections** in the Timeline Editor toolbar to either load a file or paste timestamps directly:

```text
0:00 - 0:18 Synth Intro
0:18 - 0:28 Intro Drop
0:28 - 0:38 Main Riff
0:38 - 0:57 Verse 1
1:05 - 1:27 Chorus 1
```

Also supports `.sections.json`, Audacity `.txt` label tracks, and DAW `.csv` region exports.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `Ctrl+C` | Copy selected item |
| `Ctrl+V` | Paste copied item at timeline cursor |
| `Ctrl+D` | Duplicate selected item |
| `S` | Snap selected item to timeline cursor |
| `Delete` / `Backspace` | Delete selected item |
