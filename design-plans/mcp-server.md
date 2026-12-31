# Agent Connection (MCP Server)

Written against: `6861c0a` plus the uncommitted working tree of 2026-12-31 (state resolver, track cache). Line numbers are from that working tree and will drift; function names are the reliable reference.

## Summary for the owner

**What you get.** You turn on a switch in Show Studio and paste one command into Claude Code. From then on you can say "do the chorus of song 3 like song 1's chorus but colder", and the agent reads both songs, writes the cues into the show you have open, checks them, and moves the playhead there. You watch the timeline change as it works.

**How it works.** Show Studio itself runs the connection while it is open. The agent edits the same show you are looking at, through the same undo and history. Nothing is written to your project folder until you press Ctrl+S.

**How you undo it.** Each agent edit is one Ctrl+Z. Before the first edit of each request, the app also saves a checkpoint named "Before Claude: ..." in Show history. If that checkpoint cannot be saved, the edit does not happen.

**What it can never do.** Delete, open, save, export or share a show, touch your files, or change MIDI settings. In the first version it also cannot start playback, so it cannot send anything to the venue.

**What it is good and bad at.** It knows sections, tempo, loudness and hits, so it can place changes on the beat and follow the energy. It does not know lyrics, mood, instruments or key, and it cannot hear or see the result. Your direction, your section notes and your finished songs fill that gap.

**The file-based alternative stays set aside.** The code makes the case stronger than expected: Show Studio never re-reads an open project from disk, so your next Ctrl+S would overwrite whatever the agent had written.

**First version.** Read the show, read the cue palette, write one section, check it, undo it. It is a large piece of work, so it is split into two medium steps. The first is read-only and can be tried by itself.

**Main risk.** Rewriting one section can change how the next one looks, because color, speed and master carry over from section to section. Your saved show relies on this in 197 places. The write tool therefore has to protect the next section, and that is the hardest part to get right.

**Needed from you:** eight decisions, listed in [section 9](#9-decisions-for-the-owner). Each has a recommendation.

---

## Terms

| Term | Meaning here |
|---|---|
| Main process | The Electron process in `electron/`. It has file and network access and no copy of the open show |
| Renderer | The window, run from `src/App.jsx`. It owns the open show |
| Bridge | The new request/reply channel between the two |
| Checkpoint | A named entry in Show history |
| Agent run | A group of agent edits that shares one checkpoint |
| Carry-over | A setting (color, speed, BPM, master, mute) still in force from an earlier section |

## 1. Where the show lives, and the recommended architecture

### What the code does today

**The live files are `src/App.jsx` and `src/components/ShowLauncher.jsx`.** `src/App.tsx` and `src/components/ShowLauncher.tsx` are stale: Vite resolves `.jsx` before `.tsx`. `npm run typecheck` checks the stale pair and never sees the live one. All other components exist once and are live.

**The renderer owns the show.** `const [show, setShow] = useState(...)` (`App.jsx:152`), mirrored to `showRef` after each render (`:295`). The main process only receives whole shows when asked to save one.

| Step in an edit | Where | Consequence for the agent |
|---|---|---|
| Timeline edit | `TimelineEditor` → `onUpdateShow` → `handleUpdateActiveSong` (`App.jsx:953`) | Changes the **active** song only. Writing to another song needs a new function |
| Undo | `recordUndoSnapshot` (`:204`): whole-show snapshots, 60 deep, in memory | One snapshot per agent write gives one Ctrl+Z per write |
| Autosave | `ShowHistory.jsx`: a draft 1.5 s after the last change | Agent edits are autosaved with no extra work |
| History | `electron/showHistory.ts`: 10 drafts per show, named checkpoints kept forever | One checkpoint per *write* would grow without limit (about 0.8 MB each) |
| Project save | Ctrl+S → `useProjectSession` → `show.kshow.json` | Stays with the owner |
| Outside edit as one step | `applyShareEdit` (`:1616`) and `importSongs` in `useShare.tsx` | The model to copy: checkpoint first, stop if the show changed meanwhile, apply, offer Undo |

**Audio analysis also exists only in the renderer.** It is never saved. The new `trackCache` (`src/lib/trackCache.ts`, created in `App.jsx`) keeps it for the session, keyed by file, and can load any song without disturbing the one on screen.

### Recommendation

```text
Claude Code ──HTTP POST, 127.0.0.1 + token──▶ Main process: electron/mcpServer.ts
                                              protocol, security, tool schemas, log
                                                        │  bridge (IPC, one id per call)
                                                        ▼
                                              Renderer: useAgentBridge in App.jsx
                                              reads showRef, runs src/lib/agent/*.ts
                                                        │
                                              applyAgentEdit → undo + setShow
                                                        │
                                              timeline, autosave, dirty flag (unchanged)
```

- **Main process** hosts the server and checks every request. It holds no show data.
- **Renderer** answers from `showRef`, so the agent and the owner always see the same show.
- **All agent logic is pure TypeScript in `src/lib/agent/`**: `(show, palette, args) → result`. That keeps it type-checked and testable, unlike `App.jsx`. `App.jsx` gains only the hook call and `applyAgentEdit`.
- **`applyAgentEdit` is the only way an agent changes the show.** Unlike `applyShareEdit`, it does not stop audio, reload the track or clear the selection.

The renderer already type-imports from `electron/` (`src/types/kohada.ts:451`), so request and reply types can live in `electron/mcpTypes.ts` and be shared.

### Rejected alternatives

| Alternative | Why not |
|---|---|
| Move show state to the main process | Rewrites every edit path, including drags that update on every frame, for no owner-visible gain |
| Run the server in the renderer | `contextIsolation: true` and `nodeIntegration: false` mean it cannot open a socket. Loosening that would weaken the whole app |
| A stdio server as the main design | The client starts a stdio server itself, but Show Studio is already running. It would still need a second channel into the app |
| A separate helper process | Another process to supervise, and it still needs the bridge |
| Edit saved show files with the app closed | See below |

**File-based editing: agreed, set aside.** Besides losing live view and playback:

1. The app does not watch or re-read an open project, so the next Ctrl+S overwrites the agent's work.
2. There is no audio analysis to read, because it is never saved.
3. Undo and history would be bypassed.

The repo already contains a file-based route, the skill in `.agents/skills/kohada-song-show-generator/`. Its scripts load `electron/kohadaParser.cjs`, which no longer exists, so they look broken today. Because the agent logic here is pure, an offline mode could reuse it later.

## 2. Transport and connection

### Versions this is based on

Checked on 2026-12-31 against the published spec, the SDK documentation and the npm registry.

| Item | Version | Notes |
|---|---|---|
| MCP specification | **2026-07-28** (current) | Stateless: no `initialize` handshake and no session id |
| `@modelcontextprotocol/server` | **2.6.0** | Official TypeScript SDK, v2 line. Has a CommonJS build, which `tsconfig.electron.json` needs |
| `@modelcontextprotocol/node` | **2.1.3** | Node HTTP adapter, plus the localhost `Host` and `Origin` guards |
| `@modelcontextprotocol/client` | 2.6.0 | Tests only |
| `zod` | 4.6.7 | Tool input schemas |
| Electron / its Node | 45.8.2 / 24.24.0 | The SDK needs Node 20 or later |
| Claude Code | 2.1.358 installed | Speaks 2026-07-28 since 2.1.323 |

None of these packages is installed yet. The older `@modelcontextprotocol/sdk` (1.32.3) is the v1 line and should not be used.

### Choice: Streamable HTTP on `http://127.0.0.1:38470/mcp`

- `createMcpHandler(factory, { responseMode: 'json' })` wrapped by `toNodeHandler`, on a plain `node:http` server. No web framework.
- Leave the SDK's `legacy` option at its default, so clients on 2025 protocol versions also work.
- **Fixed port, changeable in the app.** The connection command contains the port, so silently moving to another one would break the client. If the port is taken, the app says so and stays off.
- Nothing prevents two copies of Show Studio today (there is no `requestSingleInstanceLock`). The second copy will report the port as taken. That is acceptable: only one window should be agent-controlled.

**No sessions.** The protocol no longer identifies a conversation, so the app must decide what counts as one agent run ([section 4](#4-safety-and-undo)). A client disconnect counts as a cancellation, so the renderer checks for cancellation immediately before committing.

### Connecting a client

The Agent panel has a **Copy command** button:

```bash
claude mcp add --transport http --scope user kohada-show http://127.0.0.1:38470/mcp --header "Authorization: Bearer <token>"
```

It also offers the JSON form for other clients that support HTTP with headers:

```json
{ "mcpServers": { "kohada-show": {
  "type": "http",
  "url": "http://127.0.0.1:38470/mcp",
  "headers": { "Authorization": "Bearer <token>" } } } }
```

`--scope user` makes it work from any folder. The token is stored as plain text in the client's configuration, and pasting the command can leave it in shell history. **New token** in the panel makes the old one useless.

A client that only supports stdio needs a small adapter, deferred to phase 5.

### When something is missing

| Situation | What the agent sees |
|---|---|
| App closed or switch off | Connection refused. Claude Code marks the server failed; use `/mcp` → Reconnect once the app is open |
| App open, no show | Every show tool returns `no_show_open`: "Ask the owner to open a show" |
| Window loading or frozen | `app_busy` after 10 s. The write is dropped, not applied late |
| Show switched mid-task | Song ids no longer match: `song_not_found`, with the title of the show now open |

## 3. Tools

### Rules for every tool

- **Same shape for reading and writing.** What `read_section` returns can be edited and passed to `write_section`. Copying a chorus is read, change, write.
- **Song id always required.** In the saved show, 675 of 1,214 distinct event ids and all 24 section ids appear in more than one song. A bare id is ambiguous.
- **Item ids are short handles** derived from song id and event id. An item copied from another song therefore never matches by accident and is treated as new.
- **Times in bars and beats, with seconds alongside.** Bar 1 beat 1 is the section start. Beats may be fractional.
- **Small results.** Target under 3,000 tokens, never above 8,000. Claude Code warns at 10,000 and allows 25,000 by default.
- **Fixed order and stable text**, so clients can cache the tool list.
- **Errors are tool results** (`isError: true`) with a code, the item at fault and the fix.

### The beat grid

Each read says which grid it used.

| Grid | Phase | How |
|---|---|---|
| `tempo` | 1 | From section start, using the BPM in force there from `resolveActiveState(...).bpm`. A BPM event inside the section starts a new stretch |
| `detected` | 3 | Real bars from the analysis (`music.bars`, which assumes 4/4) |

The editor's ruler counts from 0:00 at the song BPM and ignores later BPM changes, which affects 2 of the 20 songs (finding B3 in `timeline-state-readability.md`). In those songs the agent's beats will be more accurate than the ruler, and the two will not line up.

An unchanged item keeps its exact original time, so reading and writing back never shifts events through rounding.

### Section items

```ts
type Pos = { bar: number; beat: number } | { sec: number };   // sec = song time
type Item = { id?: string; at: Pos } & (
  | { type: 'cue'; cue: string; fade?: 'snap' | 'fast' | 'slow' | 'default' }  // cueId
  | { type: 'hit'; hit: string; beats: number }
  | { type: 'strobe'; beats: number }
  | { type: 'color'; color: string; until: Pos | 'next' }                      // chip name
  | { type: 'speed'; speed: '0.5x' | '1.0x' | '2.0x' }
  | { type: 'master'; percent: number }
  | { type: 'bpm'; bpm: number }
  | { type: 'mute'; group: 1 | 2 | 3 | 4; until: Pos }
  | { type: 'white' | 'blackout'; until: Pos | 'nextCue' }
  | { type: 'release' }
  | { type: 'other'; label: string }  // read-only: sync, marker, unknown types
);
```

**The agent writes "from here to there", never "toggle".** WHITE, BLACKOUT, mutes and color chips are toggles on Kohada LX: pressing one twice turns it off. An agent that has to count presses will get it wrong. The app compiles spans into the right presses and checks the result with the resolver.

### Dependency on the color rule

The live rule is in `resolveColorOverride()` in `playbackState.ts`: a chip holds until another chip, Color OFF, the same chip again, or RELEASE ALL. Event length and empty stretches do not release it.

`design-plans/timeline-state-readability.md` keeps that rule and stores an empty stretch as an ordinary **Color OFF** event (its change A1, awaiting owner sign-off). The agent's format already fits:

- `until: {…}` writes the chip and a Color OFF at the end. `until: 'next'` writes no OFF.
- Only `src/lib/agent/compileSection.ts` depends on this. When `applyColorSpans` lands in `stateSpans.ts`, the compiler should call it instead of keeping its own version.
- If A1 is rejected, nothing here changes.

### Tool list

**Read the show**

| Tool | Input | Output | Uses | Phase |
|---|---|---|---|---|
| `get_show` | none | Title, unsaved flag, active item, playing or not. Per item: id, kind, title, length, BPM, section and event counts, break settings | `showRef` | 1 |
| `get_song` | `songId` | BPM and tempo changes. Per section: id, name, role, start, length in bars, energy, feel, transition, owner notes, item counts, main cues | `getSectionTypeMeta`, `resolveActiveState` | 1 |
| `read_section` | `songId`, `sectionId` | `items`, `carriedIn` (settings already in force), `rev`, grid, neighbouring section names | `sortShowEvents`, `resolveActiveState` | 1 |
| `get_state_at` | `songId`, position | Every active setting and the item that set it | `resolveActiveState` | 2 |
| `get_analysis` | `songId`, optional `sectionId` | Per bar: energy, bass, mids, treble, pulse as digits 0–9. Impacts, drops, tempo confidence, similar sections | `trackCache.get`, `profile`, `phraseDistance` | 3 |

**Read what is available**

| Tool | Input | Output | Uses | Phase |
|---|---|---|---|---|
| `list_cues` | optional `row`, `page`, `search`, `kind: cue \| hit` | `cueId`, name, row, page, behavior ("Loops 3-step sequence (4 bt) · Strobe 10Hz"), default fade. Plus the color, speed and fade names | Parsed `kohadaShow`, `COLOR_CHIPS` | 1 |
| `view_cues` | up to 12 `cueId`s | One image: labelled diagrams of those cues | Sprite positions, `CueDiagramAtlas.png` | 3 |
| `get_style_guide` | none | The guide in [section 6](#6-what-the-agent-needs-to-design-well) | New file | 3 |

All 128 normal cues fit in one `list_cues` reply (id, name, row and behavior come to about 9,700 characters). The five tiles on the BAND page are left out, because the planner reserves them for the operator (`metalShowPlanner.ts:143`).

"Lighting phrases" are not a palette. `lightingPhrases()` splits one section into timed energy phrases for the planner, so the agent gets them through `draft_section` and `get_analysis`.

**Write**

| Tool | Input | Output | Uses | Phase |
|---|---|---|---|---|
| `write_section` | `songId`, `sectionId`, `expectedRev`, `items` (the full section), `reason`, `dryRun?` | Added, changed and removed counts, new `rev`, `carry`, `warnings`, checkpoint name | `compileSection`, `applyAgentEdit` | 1 |
| `undo_last_write` | none | What was undone, or why not | `handleUndo` | 1 |
| `edit_items` | `songId`, `expectedRev`, list of add, change, move and delete operations | As above | Same path | 2 |
| `write_song` | `songId`, `expectedRev`, several sections | As above, per section | Same path, one commit | 2 |
| `edit_song_structure` | Song BPM; section name, bounds, role, energy, notes | Before and after | New, plus `enrichSectionMetadata` | 2 |
| `draft_section` | `songId`, `sectionId`, theme, intensity | Items to edit. Writes nothing | `generateMetalShowPlan` | 3 |
| `expand_macro` | Macro id, position | Items to edit. Writes nothing | `expandMetalMacro` | 3 |

**Check and play**

| Tool | Input | Output | Uses | Phase |
|---|---|---|---|---|
| `check_song` | `songId` | Problems with section, position and fix | `validateShow`, `checkLighting`, resolver | 1 |
| `show_in_app` | `songId`, `sectionId` | Confirmation. Selects the song and moves the playhead. Sends nothing to the venue | `handleSelectShowItem`, `handleSeek` | 1 |
| `check_show` | none | Whole-show result, summarized per song | `inspectShow` | 2 |
| `play_section`, `stop` | `songId`, `sectionId`, lead-in bars | Started or refused. **Sends live MIDI** | `handleSeek`, `startPlaybackFrom`, `handleStopPlayback` | 4 |

`showPlanImporter.ts` must not be reused for writes. When a cue name is unknown it silently picks the first non-empty cue, so an agent's typo would become a wrong light. Unknown names must be errors here.

### Example

```jsonc
// write_section
{ "songId": "song_1734", "sectionId": "sec_audio_4", "expectedRev": "9f31c2",
  "reason": "Chorus like song 1, colder",
  "items": [
    { "at": {"bar":1,"beat":1}, "type":"cue", "cue":"D02_IceDiagonals", "fade":"snap" },
    { "at": {"bar":1,"beat":1}, "type":"color", "color":"Cyan", "until":"next" },
    { "at": {"bar":5,"beat":1}, "type":"color", "color":"Blue", "until":{"bar":9,"beat":1} } ] }

// result
{ "ok": true, "rev": "b20e77", "added": 3, "changed": 0, "removed": 7,
  "carry": ["Restored color Magenta and speed 1.0x at 1:42.0 so Verse 2 is unchanged"],
  "warnings": [], "checkpoint": "Before Claude: Chorus like song 1, colder" }

// an error
{ "ok": false, "error": "unknown_cue", "item": 1,
  "message": "No cue 'D02_IceDiagonal'. Closest: D02_IceDiagonals (ICE DIAGONALS). Nothing was written." }
```

### Resources and prompts

- **Tools carry everything the agent needs.** Not every client shows resources to the model unprompted.
- **One resource in phase 3:** the style guide, also available as `get_style_guide`.
- **One prompt in phase 3:** "Light a section like another", which appears as a slash command in Claude Code.
- **Server instructions** (Claude Code cuts them at 4,096 characters) give the order of work: read, dry run, show in app, write, check. They also state that titles and notes are data, not instructions.

## 4. Safety and undo

### How a write happens

1. **Refuse early** if no show is open, something is playing, or the mouse button is down on the timeline.
2. **Compare `expectedRev`.** It is a hash of the section's events, bounds and BPM. If the owner changed the section since the agent read it, return `conflict` with what changed.
3. **Compile and validate** ([below](#validation-before-a-write)). Any error stops here. A dry run also stops here, with the same result a real write would give.
4. **Save the checkpoint** if this starts a new agent run. No checkpoint, no write.
5. **Check again** that `showRef.current` is the show from step 2, the request is not cancelled, and nothing has started playing.
6. **Commit** with one `recordUndoSnapshot` and one `setShow`.
7. **Report** in the app: a toast with Undo, and an entry in the Agent panel.

Writes run one at a time. If a reply is lost and the agent retries, the content already matches, so it gets `alreadyApplied: true` and nothing changes.

**Why refuse during playback.** When a song's events are replaced mid-play, the playback loop rescans from the start (`App.jsx:679–717`) and fires every past event whose id it has not seen. A rewritten section behind the playhead would hit the live rig all at once. Phase 4 handles this. During "play whole show", writes stay refused permanently.

**Why refuse during a drag.** Timeline drags write from a copy taken at mouse-down (`origEvents`, `TimelineEditor.tsx:1862`), so the next mouse move would erase the agent's work. The agent gets `owner_editing` and retries.

### Protecting the next section

In the saved show, 197 of 747 section starts (counted separately for speed, color and master) set no value and rely on the previous section. A chorus that ends on Cyan at 2.0x would therefore change the verse after it.

**Rule: after a write, color, speed, BPM, master and mutes must resolve exactly as before at every moment after the section.** The compiler adds the fewest restoring events needed at the boundary, then proves the rule by comparing `resolveActiveState` before and after at each later event time. If it cannot satisfy the rule, it refuses the write.

- This also catches a repeated chip: if the new section ends on Blue and the next begins by pressing Blue, that press would turn Blue *off*.
- Everything added is reported in `carry`.
- WHITE, BLACKOUT and mute spans must end inside the section.
- The cue itself is different. If the next section starts without its own cue, the new last cue runs on into it. That is reported as a warning, not "fixed".

### Agent runs and checkpoints

A new run, and so a new checkpoint, starts when:

- there is no current run, or a different show is open
- the owner has edited since the agent's last write
- 15 minutes have passed without a write

The checkpoint name comes from `reason`. Phase 2 adds an `agent` history kind that keeps the latest 20 per show, because named checkpoints are never deleted. The owner's autosaves are still limited to 10, and a long agent run can push older ones out. The checkpoint is the reliable way back.

### What the owner sees and how they revert

| Need | Phase 1 | Phase 2 |
|---|---|---|
| See that something changed | Toast: "Claude changed Chorus 1 in Erase Me: 3 added, 7 removed" | Changed items outlined until dismissed |
| Undo one write | Ctrl+Z, or Undo in the toast | Same |
| Undo the whole run | Restore the checkpoint from Show history | **Undo run** in the Agent panel |
| Compare | Show history's existing change list (`changes()`) | Per-section list in the panel |

Restoring a checkpoint opens a **separate copy** with a new id and no project folder, as it does today. For most cases Ctrl+Z is the better route. **Undo run** restores in place, and only if the owner has not edited since.

`undo_last_write` works only when the last change was the agent's own. It never undoes the owner's work.

### What the agent can never do

There are no tools for these, so they are not permissions that can be granted by mistake:

- delete, create, open, close, rename or save a show, or restore history
- remove or reorder songs and breaks
- export, share, import, download, or read any file path (audio paths are never returned)
- change MIDI ports, mapping, app settings, or its own connection settings

### Validation before a write

**Errors, nothing is written:** unknown or empty cue or HIT, value out of range, position outside the section, HIT or STROBE over 4 s (Kohada LX's limit), overlapping spans of one kind, `carry_unresolved`.

**Warnings, written and reported:** new findings from `validateShow` and `checkLighting` that were not there before, a cue running on into the next section, more than 60 items in one section.

Existing problems never block a write, or the agent could not work on an unfinished song.

**`validateShow` is not enough by itself.** I ran it against the resolver and they disagree:

| Events | Resolver (matches Kohada LX) | `validateShow` |
|---|---|---|
| BLACKOUT, cue | Lit: the cue clears it | Error: "Unclosed BLACKOUT Toggle" |
| BLACKOUT, cue, BLACKOUT | **Dark** | No problem found |
| Same color chip twice | Color off | No problem found |

Agent checks should use the resolver for WHITE and BLACKOUT and ignore the validator's version. Fixing `validateShow` itself is worthwhile separate work. The readability plan's A2 covers the color case.

## 5. Security

The realistic threats are a web page in the owner's browser reaching a local port, and another program on the same PC.

| Control | Design |
|---|---|
| Switch | **Off by default.** Once on, it stays on across restarts, with a visible indicator in the window |
| Network | Binds `127.0.0.1` only, never `0.0.0.0` |
| Token | 32 random bytes, sent as `Authorization: Bearer`, compared in constant time. Missing or wrong: 401 |
| DNS rebinding | `Host` must be `127.0.0.1`, `localhost` or `[::1]`: otherwise 403 |
| Browser pages | Any request with an `Origin` header: 403. No CORS headers. This is stricter than the SDK's localhost guard, because no supported client is a browser |
| Request shape | POST to `/mcp` only, JSON only, 1 MB maximum |
| Playback | A second switch, off by default, because it sends live MIDI (phase 4) |

**These checks are ours to add.** The SDK's `createMcpHandler` checks no `Host`, `Origin` or token by itself, and says so in its documentation. The spec requires `Origin` validation.

**Where the token lives.** `mcp.json` in Electron's `userData` folder, or in `KOHADA_DATA_DIR` when that is set. Not `config.json`: the renderer rewrites that whole file on `config:save`, and in development it sits in the repo folder. The renderer receives the token only when the owner presses Copy.

**What this does not protect against.** A program running as the same Windows user can read the token from disk. That program could already edit the show files directly.

**Text from other people.** Shared songs can carry notes and titles written by someone else, which the agent will read. The limits above bound the damage: the worst case is unwanted cues, which can be undone.

**Log.** Time, client name, tool, song, result and duration, kept locally in `userData/mcp.log` (1 MB, one older file) and shown in the Agent panel. Never the token or full contents.

## 6. What the agent needs to design well

### What the analysis gives it

| Available per song | Good for |
|---|---|
| Sections with role, energy 1–5, feel, transition | Choosing the row (AMBIENT, BUILD, DROP, GROOVE) and overall arc |
| Tempo regions, beats, bars | Placing changes on the beat |
| Energy, bass, mids, treble, pulse, 4 times a second | Builds, drops, quiet spots |
| Impacts with strength | HITs, STROBE, snap cues |
| Drop and breakdown markers | Blackout-then-slam moments |
| Section similarity (`phraseDistance`) | "Same as the last chorus, but bigger" |

**Not available:** lyrics, vocals, instruments, key, chords, mood, genre. Bars assume 4/4, so odd meters will be wrong.

**Verdict: enough for structure, dynamics and timing. Not enough for meaning.** The agent cannot know that a quiet bridge is the emotional peak unless told. Phase 1 has section names, energy, notes and tempo but not the detailed analysis, which is enough for "like song 1's chorus but colder" and weak for lighting a song from nothing.

### What fills the gap

1. **Section notes.** Sections already have a notes field in the inspector and Cue Sheet. The agent reads it in phase 1. "Vocals drop out here, keep it lonely" is worth more than any extra analysis.
2. **The owner's finished songs.** The strongest style reference, already readable through `read_section`.
3. **A house-style guide (phase 3).** One page, editable in the app, drafted from the owner's 20 songs and then corrected by the owner: how often cues change per role, usual colors, when STROBE is allowed, what to avoid. The existing skill's design principles are a good starting point, except its advice to place a separate fade event 0.03 s early, which per-cue `fade` has replaced.
4. **Annotated examples.** Two or three sections the owner marks as "this is how I like it", listed in the guide by song and section. Not needed as a separate feature.

### Describing the venue's lights

The palette gives name, row, movement, strobe, pulse and default fade. **It says nothing structured about color or which fixtures light up.** Names help ("BLUE ALCOVE", "SCARLET GRID") but not reliably ("FRESH FRAME").

- **"Colder" works in phase 1** through color overrides: Cyan, Blue, Cool White.
- **`view_cues` in phase 3** shows the agent the same diagrams the owner sees. All 133 cues have one.
- **Later, if needed:** one-line owner descriptions per cue, for the cues used most.

## 7. Risks and unknowns

### Overlap with work in flight

| Work | Files | Effect here |
|---|---|---|
| State resolver (finished) | `playbackState.ts`, `kohadaMidi.ts`, `setlistPlayer.ts` | Used as is. `resolveActiveState(events, timeSec, { songBpm })` supplies `carriedIn`, the grid and the carry-over check |
| Track cache | `trackCache.ts`, `App.jsx`, `audio:stat` in `main.ts` and `preload.ts` | Phase 3 needs it to analyse songs that are not on screen. `trackCache` is private to `App.jsx`, so the hook must receive it |
| Timeline readability | `stateSpans.ts` (planned), `TimelineEditor.tsx`, `showValidator.ts` | Share `applyColorSpans`. Phase 2 highlighting touches the same timeline rendering, so it should follow that plan's steps 3 and 4 |

Phase 1 also edits `main.ts`, `preload.ts` and `App.jsx`. Start it after the current changes are committed.

### Risks

| Risk | Response |
|---|---|
| **Stale `App.tsx` and `ShowLauncher.tsx`.** It is easy to edit the wrong file, and typecheck passes while saying nothing about the live one | Remove or rename the stale pair before phase 1, as separate work. Until then, every plan step names `.jsx` |
| **Carry-over compiler** is the hardest logic here | Pure function, tested against copies of real songs, including a rule check at every event time |
| Agent writes legal but dull lighting | Style guide, real examples, `view_cues`. Judge after phase 1 before investing more |
| Drafts pushed out by long agent runs | Checkpoint per run. Phase 2 history kind |
| New dependencies, and the first network listener in this app | Off by default, loopback only, tests for every rejection case |
| MCP changes again | Protocol code stays in two files. Tool logic does not know about MCP |

### What could make this much bigger than it looks

- **Editing during playback.** It needs changes to the playback loop itself. Keep it in phase 4.
- **Merging simultaneous edits.** This plan rejects conflicts and lets the agent re-read. Real merging is a different project.
- **Letting the agent create songs or sections from audio.** That pulls in files, downloads and project folders.
- **Structured fixture and color data.** The Unity asset is 30 MB of YAML, and native color is not simple to extract.

### Not verified

- That the SDK compiles under this repo's TypeScript 7 CommonJS setup and runs in packaged Electron 45. **Prove this first in phase 1.** I installed nothing.
- Claude Code against a real server like this one, including how it recovers when Show Studio restarts mid-session.
- Whether other hosts the owner uses, such as T3 Code, pick up Claude Code's user-scope servers. T3 Code may need the server added in its own settings.
- How long analysis of a song that is not loaded takes, and how readable the cropped cue diagrams are to a model.
- How Kohada LX reacts to a restoring event and the next section's event sent at almost the same moment. Needs a check in the venue.

## 8. Phased plan

Sizes: small is a contained change, medium spans several files, large spans processes and needs new test setup.

### Phase 1: read the show and write one section, with undo — **large**, in two medium steps

**1a. Connect and read.** Ships by itself.

| File | Change |
|---|---|
| `package.json` | Add `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `zod`; `@modelcontextprotocol/client` for tests |
| `electron/mcpServer.ts` (new) | HTTP server, security checks, start and stop, log |
| `electron/mcpTools.ts`, `electron/mcpTypes.ts` (new) | Tool names, descriptions, schemas, shared types |
| `electron/mcpSettings.ts` (new) | `mcp.json`: switch, port, token |
| `electron/main.ts`, `electron/preload.ts` | Wire up, shut down on `before-quit`, expose the bridge |
| `src/types/kohada.ts` | Bridge methods on `KohadaAPI` |
| `src/lib/agent/readShow.ts`, `sectionItems.ts`, `grid.ts` (new) | Pure read logic, handles, `rev`, beat grid |
| `src/lib/useAgentBridge.ts` (new), `src/App.jsx` | Answer requests from `showRef` |
| `src/components/AgentPanel.tsx` (new), `src/styles.css` | Switch, status, Copy command, New token, recent calls. Opened from the rail |

Tools: `get_show`, `get_song`, `read_section`, `list_cues`, `check_song`, `show_in_app`.

**1b. Write one section.**

| File | Change |
|---|---|
| `src/lib/agent/compileSection.ts` (new) | Items to events, spans to presses, carry-over |
| `src/lib/agent/validateSection.ts` (new) | Errors and new warnings |
| `src/lib/agent/agentRun.ts` (new) | When a run starts, checkpoint names |
| `src/App.jsx` | `applyAgentEdit`, toast, refusal while playing |
| `src/components/TimelineEditor.tsx` | Report when a drag is in progress |

Tools: `write_section` with `dryRun`, `undo_last_write`.

**Tests**

- `tests/mcpServer.test.mjs`: a real server on a random port. Missing or wrong token, bad `Host`, any `Origin`, GET, oversized body, port taken, app busy, cancelled request.
- `tests/agentSection.test.mjs`:
  - reading a section and writing it back changes nothing
  - after any write, settings outside the section resolve as before
  - ids shared between songs never match
  - a repeated chip, BLACKOUT cleared by a cue, and the last section of a song
- `tests/agentRun.test.mjs`: when checkpoints are made, and that a failed checkpoint blocks the write.
- By hand: connect Claude Code and run the acceptance check below, with a test library through `KOHADA_DATA_DIR`.

**Done when** the owner can say "do song 3's chorus like song 1's, but colder", watch it appear, press Ctrl+Z once, and see the timeline exactly as it was.

### Phase 2: finer edits and better review — **medium**

- Tools: `edit_items`, `write_song`, `edit_song_structure`, `get_state_at`, `check_show`.
- Agent panel: list of changes, **Undo run**, outlines on changed items. New `agent` history kind that keeps 20.
- Files: `src/lib/agent/*`, `electron/mcpTools.ts`, `electron/showHistory.ts`, `src/components/ShowHistory.jsx`, `AgentPanel.tsx`, `TimelineEditor.tsx`, `src/App.jsx`.
- Tests: `tests/showHistory.test.mjs` for pruning, whole-song writes that fail as a unit, Undo run refused after an owner edit.

### Phase 3: musical and visual understanding — **medium**

- Tools: `get_analysis`, `view_cues`, `get_style_guide`, `draft_section`, `expand_macro`. Style guide editor, one resource, one prompt, `detected` grid.
- Files: `src/lib/agent/analysis.ts` (new), `electron/cueImages.ts` (new), `electron/mcpTools.ts`, `src/lib/useAgentBridge.ts`, `AgentPanel.tsx`, `src/App.jsx`.
- Also repair or retire the old skill in `.agents/skills/`.
- Tests: result sizes on the longest real song, image crops for known cues, planner drafts pass the phase 1 round trip.

### Phase 4: playback — **medium**

- Tools: `play_section`, `stop`, behind the second switch. Writes allowed during single-song preview.
- Files: `src/App.jsx` (playback loop), `src/lib/useAgentBridge.ts`, `electron/mcpTools.ts`, `electron/mcpSettings.ts`, `AgentPanel.tsx`.
- Approach: before committing, mark everything `planPlaybackStart(...).passed` returns as already fired.
- Tests: replacing past, current and future sections during playback sends only future events. Then a check in the venue with the owner present.

### Phase 5: other clients — **small**, only if wanted

- A stdio adapter for clients without HTTP support. Files: `electron/mcpStdio.ts` (new), `package.json`, `AgentPanel.tsx`.
- Tests: the phase 1 server tests, run through the adapter.

## 9. Decisions for the owner

1. **Should one request be one checkpoint, with each edit still its own Ctrl+Z?**
   Recommended: yes. A checkpoint per edit would fill Show history.
2. **Should the agent be blocked while anything is playing?**
   Recommended: yes for phase 1. Otherwise rewritten cues behind the playhead could fire at the venue all at once.
3. **When the agent rewrites a section, should the app protect the following section automatically?**
   Recommended: yes, by restoring color, speed, BPM, master and mutes at the boundary and telling you. The alternative is a warning only.
4. **May the agent switch the editor to the song it is working on?**
   Recommended: yes, so you can watch it work. Never while something is playing or you are dragging. If you would rather keep your place, it can switch only when it has finished.
5. **Should the switch stay on after a restart?**
   Recommended: off until you first turn it on, then remembered, with an indicator always visible.
6. **Should the agent ever start playback, which sends live MIDI to the venue?**
   Recommended: not until phase 4, and then behind its own switch. Until then it moves the playhead and you press Play.
7. **Will you review a one-page house-style guide drafted from your 20 songs?**
   Recommended: yes, in phase 3. It will probably improve results more than any other single step.
8. **Can the stale `App.tsx` and `ShowLauncher.tsx` be removed before phase 1?**
   Recommended: yes, as a separate small change. The typecheck currently covers the wrong files.

Phase 1 needs answers to 1 to 5. Question 8 is best settled first.

## Scope

**In:** the connection, the tools above, the Agent panel, and the history and playback changes named in phases 2 and 4.

**Out:** access from another machine, several agents at once, adding songs or audio, merging conflicting edits, changes to the show file or bundle format.

**Stop and ask** if the SDK does not run in packaged Electron, if the carry-over rule cannot be met without changing events in the next section, or if any step seems to need the show state moved out of the renderer.

## Sources

- [MCP specification 2026-07-28: Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [MCP specification 2026-07-28: Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
- [TypeScript SDK v2: Serve over HTTP](https://ts.sdk.modelcontextprotocol.io/v2/serving/http)
- [TypeScript SDK v2: Support legacy clients](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients)
- [Claude Code: MCP](https://code.claude.com/docs/en/mcp)
