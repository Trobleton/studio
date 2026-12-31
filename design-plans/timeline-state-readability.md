# Timeline State Readability

Written against `6861c0a` plus the uncommitted playback work of 2026-12-31 (`src/lib/playbackState.ts`, `src/App.jsx`). Line numbers will drift, so function names are given too.

**Live files:** the app runs `src/App.jsx` and `src/components/ShowLauncher.jsx`. `src/App.tsx` and `src/components/ShowLauncher.tsx` are stale and unused. Every other component exists only as `.tsx` and is live. This spec was checked against the live files.

Mockup: `design-plans/timeline-state-readability.mockup.html`

## Summary

- A 44px **state strip** above the timeline shows the look, color, master, speed and BPM in effect at the playhead, and from when to when.
- Speed, BPM, master and color are drawn for as long as they hold. Today every change is drawn 1.6s wide.
- **Solid means held. A ring followed by a dashed line means released.** This applies to Color OFF, an empty stretch and RELEASE ALL.
- The owner's rule is confirmed: an empty stretch of the Color Override lane is released. It is stored as the existing Color OFF event. Playback, MIDI export and bundle export need no change, and saved shows play exactly as before.

## Terms

| Term | Meaning | Source |
|---|---|---|
| Look, cue | The base lighting state. One at a time, lasts until the next cue | `Main Cues` lane, `DEFAULT_TRACKS` in `TimelineEditor.tsx` |
| Color Override | One of 11 chips painted over the look's own colors, or Color OFF (index 11) | `COLOR_CHIPS` in `kohadaMidi.ts` |
| Speed | 0.5x, 1.0x or 2.0x effect speed. Not the practice **Playback Speed** in the Tools menu | `SPEED_PRESETS` in `kohadaMidi.ts` |
| BPM | Tempo sent to Kohada LX. `song.bpm` until a `bpm` event replaces it | `resolveActiveState` in `playbackState.ts` |
| Master | Grand Master, 0 to 100% | `master` event, `kohadaMidi.ts` |
| RELEASE ALL | Clears color, speed, fade, mutes, WHITE, BLACKOUT and holds. **Keeps the look, master and BPM** | `release` event, `playbackState.ts`; `ClearTransient` in Kohada LX |
| Active state | Everything in effect at a time, with the event that set each value | `ActiveState` in `playbackState.ts` |

There is only one color control. When no override is on, the look's own colors show. "Active color" and "active override" are therefore a single readout, which says either the chip or "Look colors".

## Current state and its problems

I checked these in the running app and against the saved show (20 songs).

| State | How it is shown today | Why it is hard to read |
|---|---|---|
| Speed | A 1.6s block labelled "Speed 2.0x", usually cut to "Spe..." or "S." | Nothing shows the current speed. Changes closer than the block width stack into two rows |
| BPM | A 1.6s block, plus the transport button | The button shows `song.bpm`, never the tempo at the playhead. In Erase Me it still says 94 after the change to 115 |
| Master | A 1.6s block, plus a Stage Monitor chip | The chip is Pro mode only and is cut off at the default panel height of 84px |
| Color Override | A 1.6s block with a gradient that fades out | Saved colors typically hold about 6.5 to 12s. The fade suggests the color is ending when it is not |
| Color OFF | A solid gray block | Looks like a gray color instead of the absence of one |
| RELEASE ALL | A 1.6s red block | Looks like something that lasts. Nothing shows which values it reset |
| WHITE, BLACKOUT, mutes | One block per press. The same block means on or off | You have to count presses to know the state |
| Section color dot | A glowing dot on the section | It is only an input to Plan Song. It does not change any light |

Causes in code:

- `getEventVisualWidth` (`timelineLayout.ts`) gives every instant event `max(duration, 1.6s)`. The `duration` on a color event has no effect in playback or either export.
- The Stage Monitor's `liveStageState` (`App.jsx:1836`) and `computeLiveStageForEvents` (`setlistPlayer.ts`) each have their own state rules, and both differ from Kohada LX. They ignore the chip toggle, and they keep WHITE and BLACKOUT on after the next cue. They also assume 1.0s for a HIT or STROBE with no length, where the resolver uses 0.5s.
- The first sub-row label of a lane is never drawn (`sr.top >= 26` in the track header), so SPEED has no label.

## The color rule

**An empty stretch of the Color Override lane is released.** The proposal is right, and it is nearly true already. On Kohada LX a chip stays on until another chip, Color OFF, RELEASE ALL or a second press of the same chip. Once spans are drawn to their real end, every stretch left empty is a stretch with no override.

**Store the gap as a Color OFF event where the color ends.** An empty stretch only releases the color if "off" is sent at that moment. A stored Color OFF does that: live playback, MIDI export and the show bundle already send it. The rule in `resolveColorOverride()` (`playbackState.ts`) stays as it is.

**Rejected: working the gap out without an event.** `resolveColorOverride()`, live playback, MIDI export and the show bundle would each have to learn to send "off" at the start of a gap.

**Also rejected: treating `duration` as the color's length.** Every color in the saved show carries `duration: 1.4`, which nothing has ever used. Reading it as a length would cut override time from 51 minutes to 5 (89% lost).

## Design

### 1. One source of truth

`resolveActiveState(events, timeSec, { songBpm })` in `playbackState.ts` already returns every value with its `source` event. The strip, the Stage Monitor and the timeline must all use its rules. No component may work out state by itself. In particular, the strip must not read `liveStageState`, whose rules are wrong today (see above).

**What the readout needs that `ActiveState` lacks:**

| Needed for | Missing | Where it comes from |
|---|---|---|
| The range, `3:28.7 – 3:33.5` | When the value ends, and what ends it | `end` and `endedBy` on the span, below |
| `old → new` | The previous value | The span before the current one |
| `fading in, 0.3s` | Progress of the look's fade | `cueTransitions` in `App.jsx`, already computed |
| "Off: same color placed twice" | Why the color is off | `repeatedChip` on the span: `source` is a color event other than OFF, but the value is 11 |

`ActiveState` itself does not need to change.

The timeline needs the same start and end times. Add `src/lib/stateSpans.ts`:

```ts
type SpanKind = 'set' | 'released' | 'default';

interface StateSpan<T> {
  value: T;
  start: number;                 // seconds, inclusive
  end: number;                   // exclusive; song duration for the last span
  kind: SpanKind;
  source: TimelineEvent | null;  // same event resolveActiveState reports
  endedBy: TimelineEvent | null; // null at song end
  repeatedChip?: boolean;        // color only: the same chip was pressed again
}

interface StateSpans {
  cue: StateSpan<RestoredCue | null>[];
  color: StateSpan<number>[];
  speed: StateSpan<number>[];
  bpm: StateSpan<number | null>[];
  master: StateSpan<number>[];
  fade: StateSpan<number>[];
  mutes: [StateSpan<boolean>[], StateSpan<boolean>[], StateSpan<boolean>[], StateSpan<boolean>[]];
  white: StateSpan<boolean>[];
  blackout: StateSpan<boolean>[];
}

function buildStateSpans(events, { songBpm, duration }): StateSpans;
function spanAt<T>(spans: StateSpan<T>[], t: number): StateSpan<T>;
```

To avoid a second copy of the rules, move the loop in `resolvePassed` into a small reducer that both functions drive, with `resolveColorOverride` folded into it. This must not change behaviour or the exported types: `tests/activeState.test.mjs` and `tests/playbackRestore.test.mjs` must pass unedited.

`kind` is decided as follows:

- `default`: `source` is null.
- `released`: the value is at its reset value **and** either `source` is a `release` event or the property is color. Color OFF, a repeated chip and RELEASE ALL all count.
- `set`: everything else. A speed event that sets 1.0x is `set`, because someone chose it.

A new span starts whenever `source` changes. Neighbouring released color spans are merged, so a redundant Color OFF does not add a second ring. Events at or past the song's end are not drawn as spans.

The UI looks up time `t + PLAY_BOUNDARY_SEC` (0.02s, already exported). That matches what Play fires immediately from that position.

### 2. The state strip

**Where:** new component `src/components/StateStrip.tsx`, between the Stage Monitor and `.editor-workspace-row` in `TimelineEditor.tsx`. It is outside the scroll area and is shown in both Simple and Pro. Height 44px, background `--bg-lcd`, bottom border `--border`.

**Cells, in this order, with fixed widths so nothing shifts during playback:**

| Cell | Width | Value | Example |
|---|---|---|---|
| Time | 112 | `AT PLAYHEAD`, or `● LIVE` in green while playing | 3:31.0 |
| LOOK | 216 | Cue label, with a 3px amber progress line while it fades in | GLINT FIELD |
| COLOR | 204 | 13px swatch and chip name | Purple |
| MASTER | 164 | 44px bar and percent | 97% |
| SPEED | 152 | Preset name | 2.0x |
| BPM | 142 | Tempo | 115 |
| Exceptions | rest | Tags, only while on: BLACKOUT, WHITE, STROBE, HIT + name, MUTE 1 · 3, FADE SLOW | |

Each cell has two lines. The top line is the label (9px, 800) and the time range (10px, `--text-1`). The bottom line is the value (13.5px, 700, tabular numbers).

**Where each value comes from.** `state` is the `ActiveState` at the playhead. The start of a range is `source.time`.

| Cell | Field | Shown as |
|---|---|---|
| LOOK | `state.cue` | `value.label`, or `No look` when null |
| COLOR | `state.color` | 0 to 10 is the `COLOR_CHIPS` name. 11 is `Look colors` |
| MASTER | `state.master` | 0 to 100 as a percent |
| SPEED | `state.speed` | 0, 1, 2 as 0.5x, 1.0x, 2.0x |
| BPM | `state.bpm` | The number. A null `source` means the song's own tempo |
| BLACKOUT, WHITE, MUTE | `state.blackout`, `state.white`, `state.mutes[0..3]` | Tag while `active` |
| HIT, STROBE | `state.hit`, `state.strobe` | Tag with `remainingSec` while `active` |
| FADE | `state.fade` | Tag for 0 to 2. 3 is the cue's own fade, so no tag |

**What each state looks like:**

| State | When | Look |
|---|---|---|
| Held | `kind: 'set'` | White value, range such as `3:28.7 – 3:33.5`. Use `end` for the song end |
| Changing now | From the change until one beat later, at least 0.6s | Blue tint, 2px `--accent` line on top, `now`, and `old → new` with the old value gray |
| Released | `kind: 'released'` | Gray value with a small ring, `released 3:33.5` |
| Not set | `kind: 'default'` | Gray value, `not set`. BPM says `song BPM` |

- While paused, "changing now" shows only if the playhead is within 0.02s of the change.
- A cue that starts while its fade is running shows `fading in, 0.3s` in place of the range. Use `cueTransitions`.
- During BLACKOUT the look name drops to 45% opacity. Other values stay, because they return when the blackout ends.
- Clicking a cell selects its `source` event and scrolls to it, without moving the playhead. It does nothing when `source` is null.
- Cells are buttons with a full label, for example "Color: Purple, 3:28.7 to 3:33.5".
- Pausing blacks out the rig. The time cell's tooltip says: "The rig is dark while paused. These values apply when you press Play."
- The strip always describes the playhead. Hovering a palette item changes only the Stage Monitor.

**Updating:** subscribe with `subscribePlayhead` and re-render only when a span or the "changing now" flag changes. Write the time text and fade width directly to the DOM.

**Narrow windows:** use a container query. Below 1000px hide the time ranges and use natural cell widths. Below 640px also hide the master bar and cut the look name to 90px. Cells never wrap. Exceptions stay pinned to the right edge.

**Related clean-up:**

- Relabel the transport button from `BPM` to `SONG BPM`.
- Remove the Master, Color Override and STROBE chips from the Stage Monitor.

### 3. Speed, BPM and master along the timeline

Each event is drawn as a band from its time to the end of its span, on a single row per property. Stacking goes away because spans cannot overlap.

| Property | Color | Fill height | Label |
|---|---|---|---|
| Speed | `#6366f1` | 0.5x 34%, 1.0x 62%, 2.0x 100% | `2.0x` |
| BPM | `#06b6d4` | Full | `115` |
| Master | `#10b981` | The percentage itself | `97%` |

- Fill is the color mixed 72% over `#0a0c10`. Above the fill level, mix 15%.
- Bands are separated by 1px. An event that repeats the current value still starts its own band, so it stays selectable.
- `default` and `released` spans are a 1.5px dashed `--text-2` line with a `--text-1` label. They are background only and cannot be dragged.
- RELEASE ALL does not touch BPM or master, so those bands continue under its line.
- Mutes and WHITE/BLACKOUT are drawn as bands from on to off. The event that turns one off is a ring at the end of the band, selectable, with a 12px hit area.
- Legacy `fade` events use the same bands with their current color.
- Choose this drawing by event type, not lane id, so it also works on custom tracks. Each state type gets its own row there. HIT and STROBE blocks do not change.

**Track header:** show every row label. The first one sits at the right of the title line. The rename and delete icons appear on hover in that spot, and the item count moves to the title's tooltip.

**Labels stay visible:** when a band starts off-screen, its label sticks to the left edge of the view. Use `position: sticky; left: 8px; align-self: flex-start` on the label and `overflow: clip` on the block. `overflow: hidden` breaks it.

### 4. Color spans

| Situation | What is drawn |
|---|---|
| Start | The time of the color event |
| Next color | The span ends there. Hard edge, no ring |
| Color OFF or an empty stretch | Ring, then a dashed line until the next color |
| RELEASE ALL | The same ring and dashed line, plus the release line (section 5) |
| Same chip again | Amber ring and "Off: same color placed twice" |
| Section boundary | Nothing. Sections do not end colors |
| Song end | The span runs to the end of the song. No ring |
| Before the first color | Dashed line from 0:00. No ring |

- Fill is the flat chip color with no gradient. Text is `#0a0c10`, except on Blue, Magenta and Purple, where it is white.
- Label is name and length (`Magenta 9.8s`), then the name alone, then nothing, depending on measured text width. The tooltip always has name, start, end and length.
- Released label is `Released · look's own colors` from 190px, `Released` from 74px, then none.
- The ring is 11px, 2px `--text-0`, and sits just after the boundary so that it never covers a color. Leave it out when the released stretch is under 14px.

### 5. RELEASE ALL

- In the RELEASE row it is an outlined flag with the `RotateCcw` icon the palette already uses. Its width follows its text, not time. When the next flag is too close, show only the icon.
- A 1.5px `--text-0` line at 55% opacity runs from the Color Override lane down to the flag.
- A ring appears only on rows whose value it actually changed. The usual RELEASE ALL at 0:00 therefore shows only its flag.
- Red is dropped here. It reads as an error and clashes with the Red chip.

### 6. Edge cases

| Case | Rule |
|---|---|
| Overlapping colors | Cannot happen: one override exists at a time and the later event wins |
| Two events of one type at the same time | The last one wins. A 6px amber tick at that time selects the hidden one |
| Very short spans | At least 3px wide, no padding or label, at least 12px hit area. If two hit areas overlap, the nearer start wins |
| Fully zoomed out (8 px/s) | Labels go first. Color, fill height, rings and dashes remain |
| Section with nothing set | Bands run straight through it |
| Value from an earlier section | The strip shows when it was set. Its tooltip adds the section, such as "set in Chorus 1" |
| Value from an earlier song | Does not happen. Play resets the rig and applies this song's state |
| Color events on another track | Drawn on that track. The Color Override lane shows the same span at 45% opacity, not editable, with "set on Track 5" |
| Non-color events on the Color Override lane | Drawn as today, on a row below the spans |

Section dot: remove the glow and change its tooltip to "Plan Song color: Magenta. Does not change the lights by itself."

### 7. Editing colors

This is the part that needs approval (A1). The user edits spans, and the app writes the matching events. Add to `stateSpans.ts`:

```ts
interface ColorSpan { chip: number; start: number; end: number; startId: string; endId?: string }
function colorSpans(events, duration): ColorSpan[];               // held spans only
function applyColorSpans(events, spans, duration): TimelineEvent[];
```

`applyColorSpans` does the following:

1. Clip spans to the song and to the first RELEASE ALL after their start. Drop any shorter than 0.1s.
2. Merge touching spans of the same chip.
3. Replace all color events. Write a color event at each start, and a Color OFF at each end unless the next span starts there, a RELEASE ALL is there, or the song ends there. Treat times within 1ms as equal. Reuse existing event ids and lanes.

It runs only when a color is edited. It must keep the color state the same at every moment outside the edit.

| Action | Result |
|---|---|
| Drag a right edge left | The color ends earlier and the rest is released |
| Drag an edge over a neighbour | The dragged span wins and the neighbour is trimmed |
| Drag an edge past a RELEASE ALL | Stops at it |
| Drag or nudge a span | Start and end move together. It wins where it lands, and its old place is released |
| Delete a span | That stretch is released |
| Drop a chip on a released stretch | Runs until the next color, RELEASE ALL or song end |
| Drop a chip on a span | On the first 48px (at most 40% of the span) it swaps the color, with the existing SWAP badge. Further in, it starts there and runs to the end of that span |
| Double-click a chip in the palette | Same as dropping it at the playhead. If that color is already on, do nothing and show "Purple is already on here" |
| Duplicate or paste a span | Keeps its length. Duplicate starts where the original ends |

- Group drags move the selected spans together with their own Color OFF events, then run `applyColorSpans` once.
- Calculate each drag frame from the events as they were at mouse-down, and record one undo step.
- Selecting a released stretch selects its Color OFF. Deleting that lets the earlier color run on.
- Add an **Ends** field beside Start in the color inspector.
- Only color payloads can swap a color span. Anything else dropped there is added to the lane.
- Speed, BPM and master have no gaps. Dragging their right edge moves the next event, as Main Cues do (`startResizeCueEdge`).

## Behaviour and data changes needing owner sign-off

Everything not listed here is visual only.

| # | Change | Risk to saved shows |
|---|---|---|
| **A1** | **Color editing works on spans.** Trimming, moving or deleting a color releases the space it leaves by writing a Color OFF, so playback and both exports send "off" at that moment. Today, deleting a color lets the previous one run on | None until a color is edited. After that the song gains ordinary Color OFF events that older versions also play correctly |
| **A2** | **Preflight warns about the same color placed twice**, with a one-click fix that removes the second event. Plan Song also stops creating it when re-planning one section | None until the fix is clicked. It then changes the lights: in Erase Me, Purple would stay on from 3:36.2 to the end (8.4s) instead of turning off |
| **A3** | **The Stage Monitor and Saved Shows preview use the shared state.** WHITE and BLACKOUT clear on the next cue, and a repeated chip shows as off, as on Kohada LX | None. Only the preview changes, not what is sent |

**Only if you prefer gaps without a stored event (not recommended).** An empty stretch would then have to send "off" by itself, which changes live playback, MIDI export, the show bundle and `resolveColorOverride()`. It also needs a length for every color. The only one stored today is the unused 1.4s, which would cut override time in the saved show by 89%.

These are mismatches I found on the way. They are not part of this design and can be decided separately:

| # | Finding | Recommendation |
|---|---|---|
| **B1** | If a song has no master event, live playback uses 100% but the show bundle uses 80%. All 20 saved songs set master at 0:00, so none are affected | Have Preflight suggest a master at 0:00. Leave the bundle format alone |
| **B2** | An **ambient** break keeps the previous song's color override live, but the bundle clears it | Send RELEASE ALL before the ambient look in live playback. This changes live output during those breaks |
| **B3** | The beat grid and snapping use the song BPM and ignore later BPM changes. This affects 2 of the 20 songs | Fix as separate work. Changing it alters where new events snap |

## Open questions for the owner

1. **When you delete a color, should that space be released?** I assumed yes, following your rule. The alternative is today's behaviour, where the previous color runs on.
2. **How long should a newly dropped color last?** I assumed until the next color, as today. It could stop at the end of the section instead.
3. **In Erase Me, should Purple stay on through the outro (from 3:36.2)?** At the moment it switches off there, which looks accidental.

## Implementation breakdown

Each step can ship on its own. Steps 1, 3 and 4 need no approval.

**Before starting:** edit `src/App.jsx` and `src/components/ShowLauncher.jsx`, never their stale `.tsx` twins. `tsc` checks the stale `App.tsx`, so a clean type check says nothing about `App.jsx`. Run the app to check changes there.

1. **State spans.** `src/lib/stateSpans.ts` (new), `src/lib/playbackState.ts` (reducer refactor, no behaviour change), `tests/stateSpans.test.mjs` (new).
   - Test: at every event time and between each pair, `spanAt` returns the same value and source as `resolveActiveState`.
   - Test each ending in section 4, two events at one time, and an empty song. Existing playback tests still pass.
2. **State strip and shared preview (A3).** `src/components/StateStrip.tsx` (new), `src/components/TimelineEditor.tsx`, `src/App.jsx` (`liveStageState` built from `resolveActiveState`, keeping its prop shape and transition fields), `src/lib/setlistPlayer.ts` (`computeLiveStageForEvents`), `src/styles.css`.
   - `src/components/ShowLauncher.jsx` draws the Saved Shows preview from `liveStageState`. It needs checking, not editing.
   - If A3 is not approved, ship the strip alone.
3. **Speed, BPM, master, mute and accent bands.** `src/lib/timelineLayout.ts`, `src/components/TimelineEditor.tsx`, `src/styles.css`.
   - Pass the spans into `computeLaneLayout` and take widths from them. Keep one layout item per event, so selection and marquee still work.
4. **Color spans and release visuals, display only.** Same files as step 3. Dragging, deleting and dropping still work as today.
5. **Repeated color check (A2).** `src/lib/showValidator.ts`, `src/components/PreflightModal.tsx` if needed, `src/lib/metalShowPlanner.ts` (start `lastColor` from the color active at the section's start), `tests/songPlanner.test.mjs`.
6. **Color span editing (A1).** `src/lib/stateSpans.ts`, `src/components/TimelineEditor.tsx`, `src/App.jsx` (`handleQuickAddEvent`), `tests/stateSpans.test.mjs`.
   - Test: `applyColorSpans(events, colorSpans(events))` leaves the color state unchanged at every time.
   - Test each row of the table in section 7, and that MIDI and bundle export succeed on the result.

Steps 3 and 4 should ship close together, so that solid and dashed mean the same thing in every lane.

## Acceptance checks

- In Erase Me at 3:31.0, the strip shows GLINT FIELD, Purple, 97%, 2.0x and 115 BPM.
- Press Play from ten positions. The strip matches the values in the MIDI log's `RESTORE` lines.
- Opening and saving a show without editing it leaves its events unchanged. MIDI export is byte-identical before and after steps 1 to 5.
- Try 8, 28 and 300 px/s, a 640px window, Simple and Pro, and at least one light-accent theme such as Cashmere Sand.
- Dragging stays smooth in the longest song. Rebuild spans only when events, duration or song BPM change.
- With reduced motion on, "changing now" does not animate.

## Scope

Not included: the look of Main Cues and HIT blocks, the section strip beyond its dot, the palette, the Cue Sheet, the break editor, and the strip on the Saved Shows screen.
