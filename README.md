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

## Downloading a YouTube Music Playlist

In the **Show Designer** panel (left dock of the Timeline Editor), click **Download Playlist…**, paste a `music.youtube.com` playlist or album link, pick a folder, and press **Download**.

- Every track is saved as an MP3 named by its playlist position — `01 - Title.mp3`, `02 - Title.mp3`, … — so the folder sorts in playlist order (3 digits for playlists of 100+ tracks).
- Accepted links: `https://music.youtube.com/playlist?list=…` (including album `OLAK5uy_…` lists), `https://music.youtube.com/watch?v=…&list=…` (the whole playlist is downloaded, not the single song) and album page addresses (`/browse/MPREb_…`). The playlist must be public or unlisted.
- Running it again on the same folder only fetches what is missing. If the playlist was reordered, earlier downloads are renamed to their new position instead of being downloaded twice (tracked in a small `.kohada-playlist.json` file in that folder). Files of tracks removed from the playlist are left alone.
- Unavailable, private, region-locked or age-restricted tracks are skipped and listed with the reason at the end; the other tracks keep their real playlist numbers.
- Closing the dialog does not stop a download: the button shows its progress, and a notification appears when it finishes. **Cancel download** (or closing the app) stops it and removes partial files.

**No manual setup:** the first download fetches [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/latest) (~24 MB) and [ffmpeg](https://github.com/yt-dlp/FFmpeg-Builds/releases/latest) (~95 MB) into the app's per-user data folder (`%APPDATA%\kohadashowstudio\tools` when run from source; the exact path is in the **Update yt-dlp** tooltip), verifying their published SHA-256 checksums. Copies already on `PATH` are used if present. yt-dlp also needs a JavaScript runtime for YouTube; the app uses its own bundled Electron/Node for that. If a download starts failing after YouTube changes something, use **Update yt-dlp** in the dialog. Set the `KOHADA_TOOLS_DIR` environment variable to keep the tools somewhere else.

Unit tests for the downloader logic: `node --test`.

---

## Project Folders

A show is saved as a **project folder**: one folder that holds the show file and every audio file it uses, so it can be moved, backed up or handed to another tool as a unit.

- **Save** (Ctrl+S, or the Save button in the left rail) writes the project. A show that has no project folder yet (new, imported, restored from history, or from the old library) asks where to put it first.
- **Save As** (Ctrl+Shift+S, the button under Save) chooses or creates a folder. Saving an existing project to another folder copies its audio along and makes it a separate project.
- **Open Project…** (File menu, or the button on the Saved Shows page) opens a project folder or its `show.kshow.json`. This is also how a project that was moved or renamed is reopened.
- With a project open, **Add Song** / drag-and-drop / plan import copy the audio file into the project's `audio` folder. A file that is already inside the project folder is used where it is. An existing file is never overwritten: an identical one is reused, a different one with the same name is kept and the new one is named `Name (2).mp3`.
- **File → Collect Files into Project…** copies audio that is still outside the folder (it lists the files and total size first, and reports anything missing per song). It is also offered when such a show is saved.
- Browse dialogs start in the project folder, exports start in `<project>/exports`, and **Download Playlist** defaults to `<project>/audio`.
- A dot before the show name in the title bar (and on the Save button) means there are unsaved changes; closing the window, opening another show or starting a new one asks first.
- Shows saved by older versions (`shows/*.kshow.json`) still list, open and play. Saving one puts it in a project folder; the old file is left in place and hidden from the list while that project is known.
- Version history (autosave drafts and named checkpoints) is separate from saving and stays on this computer; it is not part of the project folder.

### Folder layout and file format (interface for other tools)

```
<ProjectFolder>/
  show.kshow.json   the project file (fixed name, UTF-8 JSON)
  audio/            audio files used by the show
  exports/          reserved for export output; created on demand, never read by the app
  palette/          only in a project received from someone: the names and preview pictures of their light palette
```

`show.kshow.json` is the show object the app has always written, plus:

| Field | Meaning |
| --- | --- |
| `projectFormat` | Schema version, integer, currently `1`. A file with a higher number is refused. |
| `items[]` | The one run order: songs (`kind: "song"`) and breaks (`kind: "break"`) in play order. `items[].id` is permanent: it never changes on rename, reorder, save, Save As, collect, load or replace-audio. |
| `items[].audioPath` | Song audio. Inside the project: path **relative to the project folder, forward slashes**, e.g. `"audio/01 - The Warning.mp3"` (never `..`, never a drive letter). Audio not yet collected stays an absolute path (`"D:\\music\\x.mp3"`) and is "external". Two songs may reference the same file. |
| `audioPath` (top level) | Legacy mirror of the active song's audio; same path rules. Ignore it when `items` is non-empty. |
| `items[].events[].time` | Cue times in seconds from the start of the decoded audio file. |
| `items[].cuesNeedReview` | `true` after the song's audio was replaced and until the user marks its cues reviewed; absent otherwise. |
| `audioFiles` | Table keyed by the relative path of every referenced audio file that is inside the project and present on disk: `{ "sha256": hex, "bytes": int, "duration": seconds or null, "sampleRate": Hz or null, "channels": int or null }`. Rewritten on every save from the files themselves (hash/size re-read when a file's size or modified time changes). `duration` is the decoded duration of the song(s) using the file. `sampleRate`/`channels` come from ffprobe when the app's managed ffmpeg is installed, otherwise from the file header for WAV, MP3, FLAC, Ogg Vorbis and Ogg Opus; other formats (M4A/AAC, WebM) are `null`. |
| `shared` | Only after something was received from someone: which version of each song it started from, so a later import can tell who changed what. Other tools can ignore it. |

The file never contains the project folder's own location. It is written to a temporary file and renamed, and audio is copied under a temporary name (`*.part-xxxxxxxx`) and renamed when complete, so a referenced name is always a complete file. The app never deletes or renames audio files in a project.

Known project folders are remembered in `config.json` under `projects` (`[{ dir, id, title, updatedAt }]`); a folder that is no longer there is shown on the Saved Shows page with **Locate…** and **Forget**.

## Working with Other People

Everything travels as one file you send however you like (chat, USB stick, shared drive). There are no accounts and nothing is uploaded by the app. The other person needs Kohada Show Studio too (`npm run pack:portable` makes a single `.exe` in `release/`).

- **Hand off a whole project:** **Send Project** (under the run order) makes a `.kproject` file. The other person chooses **Open Shared**, picks the file and a place for it, and gets their own copy.
- **Let someone edit one song:** the paper-plane button on a song makes a `.ksong` file. They open it, edit, save, and send it back the same way.
- **Bring edits back:** open your show, then **Open Shared** (or drop the file on the window). You see what they changed in each song and choose **Replace mine**, **Keep both** or **Leave out**. If you both edited a song it says so and suggests keeping both. The run order and breaks are never changed by an import.
- **Changed your mind:** **Undo** on the message or Ctrl+Z. A checkpoint named "Before importing …" is also kept in Show history. Nothing is written to the project until you save.
- **Without the audio:** untick the audio when sending to keep the file small. The other person points **File → Find Missing Audio…** at a folder with their copy of the song. Files are recognised by content first, then by name; a different recording is flagged so the cues get checked.

Both files are zips holding `kohada-package.json` (format version, shows/songs, checksums), `audio/` and `palette/`. A file from a newer version is refused with a request to update. They are for people; the venue still gets the `.kshowbundle` from **Export Show**.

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
