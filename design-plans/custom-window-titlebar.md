# Custom Theme-Synced Window Title Bar

Written against: 476bc4a

## Evidence chain

- Surface: Electron application shell (`electron/main.cjs`, `electron/preload.cjs`, `src/App.jsx`, `src/styles.css`)
- Problem: The Electron `BrowserWindow` renders the default OS-managed Windows title bar (`electron/main.cjs:57-73` omits `titleBarStyle: 'hidden'` / `frame: false`), creating a visually mismatched native top bar above a custom dark, multi-theme studio UI (`src/lib/uiThemes.js` defines 11 themes applied to `document.documentElement` via `applyUiTheme`).
- Design evidence:
  - `src/styles.css:3-24` (`:root` surface, border, text, accent, and danger tokens: `--bg-0`, `--bg-1`, `--bg-2`, `--bg-3`, `--border`, `--border-hi`, `--text-0`, `--text-1`, `--text-2`, `--accent`, `--rose`)
  - `src/styles.css:62-97` and `src/styles.css:1180-1255` (`.app-shell`, `.activity-rail`, `.rail-btn`, `.workspace-main` flat matte native desktop chrome language)
  - `src/lib/uiThemes.js:61-178` (`UI_THEMES` and `applyUiTheme` dynamically updating CSS custom properties on `:root`)
  - `electron/main.cjs:57-78` (`BrowserWindow` config already removes the native menu bar via `Menu.setApplicationMenu(null)` and `mainWindow.removeMenu()`, confirming native Windows menu chrome is intentionally excluded)
- Owner: `electron/main.cjs` (window frame configuration + window control IPC), `electron/preload.cjs` (`window.kohadaAPI` bridge), `src/App.jsx` (root shell layout), `src/components/TitleBar.jsx` (new shell-level component), `src/styles.css` (title bar styling)
- Scope and affected surfaces:
  - `electron/main.cjs`
  - `electron/preload.cjs`
  - `src/components/TitleBar.jsx` (new)
  - `src/App.jsx`
  - `src/styles.css`
  - Indirectly inherits across all three views mounted inside `.workspace-main`: `TimelineEditor`, `ShowLauncher`, and `MidiSetupView`
- Uncertainty: None for desktop Electron on Windows. If the app is ever opened in a plain browser via `npm run dev` (without `window.kohadaAPI`), `<TitleBar />` must gracefully omit or no-op window control buttons so browser dev previews do not throw.

## Design decision

Replace the OS-rendered Windows title bar with a slim (`32px`), flat matte custom `<TitleBar />` rendered inside the Electron web contents and driven by the existing CSS theme tokens (`--bg-1`, `--bg-2`, `--border`, `--text-0`, `--text-1`, `--accent`, `--rose`).

Configure `BrowserWindow` with `titleBarStyle: 'hidden'` (without `titleBarOverlay`) so Windows 11 preserves native DWM rounded corners, drop shadow, and Aero Snap / drag-to-maximize behavior while handing the full top chrome to our renderer. Expose minimal window-control IPC methods on `window.kohadaAPI` (`windowMinimize`, `windowToggleMaximize`, `windowClose`, `windowIsMaximized`, `onWindowMaximizedChange`) and synchronize the maximize/restore icon state with `mainWindow` `maximize` and `unmaximize` events.

Restructure `.app-shell` in `src/App.jsx` into a vertical column containing `<TitleBar />` (`32px`, `flex-shrink: 0`) above an `.app-body` horizontal flex row containing `<aside className="activity-rail">` and `<main className="workspace-main">`. Keep the title bar calm and uncluttered: brand mark + app title + subtle active show/view context on the left, open drag region (`-webkit-app-region: drag`) across the center, and Windows-ordered Minimize, Maximize/Restore, and Close buttons (`-webkit-app-region: no-drag`) on the right.

## Reuse

- CSS custom properties from `src/styles.css:3-24` and `src/lib/uiThemes.js:23-57`: `--bg-1`, `--bg-2`, `--bg-3`, `--border`, `--border-hi`, `--text-0`, `--text-1`, `--text-2`, `--accent`, `--btn-primary-start`, `--btn-primary-border`, `--rose`
- Icon library: `lucide-react` (`Minus`, `Square`, `Copy` or custom crisp 10px restore SVG, `X`, `Sparkles`/`Sliders` or existing brand icon style)
- Exemplar: `.activity-rail` and `.rail-btn` in `src/styles.css:1184-1234` for flat matte chrome, subtle border separators, and fast `0.1s ease` hover transitions; `.brand` / `.brand-badge` in `src/styles.css:81-97` for studio brand mark proportions; `electron/preload.cjs` for `kohadaAPI` IPC naming and `contextBridge.exposeInMainWorld` pattern

New primitive justification: `src/components/TitleBar.jsx` is required because no window-chrome component exists in the codebase (`src/App.jsx:1248` currently has no top bar and relies on the OS frame). It belongs in `src/components/TitleBar.jsx` and is consumed solely by `src/App.jsx` as the single top-level application shell header.

## Changes

1. `electron/main.cjs`
   - Change:
     - In `createWindow()` (`electron/main.cjs:57-73`), set `titleBarStyle: 'hidden'` (and update `backgroundColor: '#0a0c10'` to match `--bg-0`). Keep `autoHideMenuBar: true`, `Menu.setApplicationMenu(null)`, `mainWindow.setMenu(null)`, and `mainWindow.removeMenu()`.
     - Attach `mainWindow.on('maximize', ...)` and `mainWindow.on('unmaximize', ...)` listeners that send `'window:maximized-changed'` with a boolean (`true` / `false`) to `mainWindow.webContents` (guarded with `!mainWindow.isDestroyed()`).
     - Register IPC handlers:
       - `ipcMain.handle('window:minimize', () => mainWindow?.minimize())`
       - `ipcMain.handle('window:toggleMaximize', () => { if (!mainWindow) return false; if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize(); return mainWindow.isMaximized(); })`
       - `ipcMain.handle('window:close', () => mainWindow?.close())`
       - `ipcMain.handle('window:isMaximized', () => Boolean(mainWindow?.isMaximized()))`
   - Preserve: All existing `kohada-atlas` protocol handling, Web MIDI permission handlers, Alt-key menu suppression, window dimensions (`1440x900`, `minWidth: 640`, `minHeight: 480`), and all existing IPC handlers.
   - Verify: Launching Electron displays no native Windows title bar while keeping native window resizing, dragging, double-click maximize, and Aero Snap.

2. `electron/preload.cjs`
   - Change: Expose the following methods on `window.kohadaAPI`:
     - `windowMinimize: () => ipcRenderer.invoke('window:minimize')`
     - `windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize')`
     - `windowClose: () => ipcRenderer.invoke('window:close')`
     - `windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized')`
     - `onWindowMaximizedChange: (callback) => { const handler = (_evt, isMax) => callback(isMax); ipcRenderer.on('window:maximized-changed', handler); return () => ipcRenderer.removeListener('window:maximized-changed', handler); }`
   - Preserve: `contextIsolation: true`, `nodeIntegration: false`, and all existing `kohadaAPI` methods.
   - Verify: Renderer can query and subscribe to maximized state and invoke minimize, toggleMaximize, and close without exposing `ipcRenderer` directly.

3. `src/components/TitleBar.jsx` (new file)
   - Change: Create a self-contained `<TitleBar activeTab={activeTab} showTitle={show.title} />` component:
     - Height `32px`, `display: flex`, `align-items: center`, `justify-content: space-between`, full width, styled with `.window-titlebar` (`-webkit-app-region: drag`).
     - Left cluster: compact `18px × 18px` brand mark (using `--btn-primary-start` and `--btn-primary-border`), `Kohada Show Studio` title (`11.5px`, `font-weight: 700`, `color: var(--text-0)`), a subtle separator, and a muted context label (`showTitle || 'Untitled Show'` when on `'editor'`, `'Saved Shows'` on `'launcher'`, `'MIDI Setup'` on `'midi'`, truncated cleanly with `text-overflow: ellipsis`).
     - Right cluster (`-webkit-app-region: no-drag`): Render Minimize, Maximize/Restore, and Close buttons only when `window.kohadaAPI?.windowClose` exists.
     - On mount, call `window.kohadaAPI?.windowIsMaximized?.()` to seed `isMaximized` state and subscribe via `window.kohadaAPI?.onWindowMaximizedChange?.(setIsMaximized)`, cleaning up the listener on unmount.
     - Use native-accessible `title` and `aria-label` attributes (`Minimize`, `Maximize` / `Restore`, `Close`) and `type="button"` on all three controls.
   - Preserve: Do not duplicate navigation tabs, file menus, theme switchers, or MIDI indicators that already live on `.activity-rail`.
   - Verify: Switching themes immediately recolors the title bar and window controls; dragging the title bar moves the window; double-clicking toggles maximize; clicking each control performs the matching OS window action.

4. `src/App.jsx`
   - Change:
     - Import `TitleBar` from `./components/TitleBar`.
     - Update the root wrapper in `src/App.jsx:1248-1620` from `<div className="app-shell frameless">` (row layout) to:
       ```jsx
       <div className="app-shell">
         <TitleBar activeTab={activeTab} showTitle={show.title} />
         <div className="app-body">
           <aside className="activity-rail">...</aside>
           <main className="workspace-main">...</main>
         </div>
         {toast && <div className="toast">{toast}</div>}
       </div>
       ```
   - Preserve: All `.activity-rail` popovers (`showFileMenu`, `showThemeMenu` anchored at `left: 46, bottom: 0`), `ResizeHandle` persistence, `TimelineEditor`, `ShowLauncher`, `MidiSetupView`, keyboard shortcuts, and toast notifications.
   - Verify: The viewport fills `100vh` with zero outer scrollbars, `.activity-rail` and `.workspace-main` share the exact remaining height (`calc(100vh - 32px)` via flex `flex: 1; min-height: 0`), and bottom-anchored rail popovers remain fully visible.

5. `src/styles.css`
   - Change: Add shell body and custom title bar classes near the layout section (`src/styles.css:1177-1255`):
     - `.app-body { flex: 1; display: flex; flex-direction: row; min-height: 0; min-width: 0; overflow: hidden; }`
     - `.window-titlebar { height: 32px; background: var(--bg-1); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; padding-left: 10px; flex-shrink: 0; -webkit-app-region: drag; user-select: none; z-index: 40; }`
     - `.window-titlebar-left { display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden; }`
     - `.window-titlebar-brand { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; color: var(--text-0); letter-spacing: -0.01em; white-space: nowrap; }`
     - `.window-titlebar-sep { width: 1px; height: 12px; background: var(--border); flex-shrink: 0; }`
     - `.window-titlebar-context { font-size: 11px; font-weight: 500; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`
     - `.window-controls { display: flex; align-items: stretch; height: 100%; -webkit-app-region: no-drag; flex-shrink: 0; }`
     - `.window-ctrl-btn { width: 42px; height: 100%; border: none; background: transparent; color: var(--text-1); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: background 0.1s ease, color 0.1s ease; }`
     - `.window-ctrl-btn:hover { background: var(--bg-2); color: var(--text-0); }`
     - `.window-ctrl-btn:active { background: var(--bg-3); }`
     - `.window-ctrl-btn.close:hover { background: var(--rose); color: #ffffff; }`
     - `.window-ctrl-btn.close:active { filter: brightness(0.9); }`
   - Preserve: All existing theme variable bindings, `.activity-rail`, `.workspace-main`, `.native-transport-bar`, `.dialog` z-index (`z-[1000]` remains above `.window-titlebar` `z-index: 40`), and scroll containment rules.
   - Verify: No vertical overflow on `100vh`, crisp 1px border between title bar and workspace, and full theme parity across all 11 themes in `UI_THEMES`.

## Scope

- Inherit: All top-level application views (`TimelineEditor`, `ShowLauncher`, `MidiSetupView`) receive the custom title bar automatically via `src/App.jsx`.
- Verify:
  - `src/components/TimelineEditor.jsx` (ensure `100vh` flex sizing and bottom-anchored/overflowing panels stay within `.workspace-main` without clipping)
  - `src/components/ui/dialog.jsx`, `CueSheetModal`, `PreflightModal` (ensure `fixed inset-0 z-[1000]` modals overlay cleanly and remain closable)
  - `.activity-rail` File and Theme popovers (`src/App.jsx:1306-1425`)
  - Narrow window widths down to `minWidth: 640` (`electron/main.cjs:60`)
- Exclude:
  - Redesigning `.activity-rail` or moving navigation/file/theme controls into the title bar
  - Adding macOS traffic-light positioning (the app is a Windows VRChat MIDI studio per `package.json:4`)
  - Modifying `index.html` or unrelated CSS rules (e.g., unused legacy `.topbar` classes can remain untouched unless explicitly scoped)

## Validation

- Product: Launch the desktop app; confirm the native Windows title bar is gone and replaced by the slim `32px` Kohada Show Studio title bar with working drag, double-click maximize, Aero Snap, Minimize, Maximize/Restore (with icon sync), and Close.
- Interface:
  - Switch through multiple themes in the Theme Switcher popover (e.g., `Kohada Default`, `Cashmere Sand`, `Velvet Bordeaux`, `Kyoto Matcha`) and confirm the title bar background, border, text, and button hover states update immediately.
  - Test all three tabs (`Timeline Editor`, `Saved Shows`, `MIDI Setup`), long show titles (ellipsis truncation without pushing window controls), narrow `640×480` window size, and maximized vs. restored window states.
  - Open `CueSheetModal`, `PreflightModal`, and `Dialog` overlays to verify layering and dismissal.
- System: Confirm `<TitleBar />` reuses existing `:root` CSS variables from `src/styles.css` / `src/lib/uiThemes.js` and `window.kohadaAPI` IPC conventions without introducing hardcoded hex colors (except `#ffffff` on the `--rose` close hover) or parallel theme logic.
- Repository: `npm run build` → exits with code `0` and produces updated bundle in `dist/` with no Vite/Rollup errors.

## Stop conditions

- Stop if `titleBarStyle: 'hidden'` on Electron `45.8.2` on Windows still draws native caption buttons or breaks Aero Snap; in that case, confirm whether `frame: false` is required before proceeding.
- Stop if `TimelineEditor` or `ShowLauncher` has hardcoded `100vh` heights inside `.workspace-main` that cause a `32px` vertical overflow once `<TitleBar />` is added (audit and fix only if confirmed).

## Design documentation

- After acceptance and validation: None (`DESIGN.md` does not currently exist in this repository).
