pub mod launcher;
pub mod light_palette;
pub mod midi_setup;
pub mod modals;
pub mod setlist;
pub mod show_panel;
pub mod timeline;
pub mod title_bar;

use crate::audio_engine::{analyze_audio_file, AudioPlayer};
use crate::importers::{
    apply_preflight_fix, compute_cue_transitions, compute_live_stage_state, expand_metal_macro,
    generate_auto_show_plan, parse_external_sections, parse_show_plan, sort_show_events,
    validate_show,
};
use crate::kohada_parser::{parse_kohada_show_asset, AtlasImageCache};
use crate::midi_engine::KohadaMidiEngine;
use crate::midi_exporter::build_midi_file_bytes;
use crate::models::{
    default_tracks, now_millis, AppConfig, KohadaShow, LiveStageState, MidiPortInfo, Setlist,
    SetlistEntry, Show, ShowEvent, ShowItem, SpriteRect, TransitionInfo, ValidationReport,
};
use crate::storage::{
    default_asset_path_if_exists, pick_audio_file, pick_kohada_asset_file, pick_kohada_atlas_file,
    pick_sections_file, pick_show_plan_file, save_kshow_dialog, save_midi_dialog, Storage,
};
use crate::theme::{
    c, get_theme, with_alpha, ACCENTS, COLOR_CHIPS, FADE_PRESETS, GROUP_MUTES, ROW_META,
    SPEED_PRESETS, StudioTheme,
};
use gpui::*;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainTab {
    Editor,
    Launcher,
    Setlist,
    MidiSetup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeftDockTab {
    Show,
    Palette,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaletteTab {
    Cues,
    Hits,
    Colors,
    Fx,
    Macros,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaletteSort {
    ByGroup,
    ByPage,
    Alpha,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MidiWizardTab {
    Core,
    Tiles,
    Hits,
    Colors,
    Fx,
}

pub struct StudioApp {
    pub storage: Storage,
    pub config: AppConfig,
    pub theme: StudioTheme,
    pub midi: KohadaMidiEngine,
    pub midi_outputs: Vec<MidiPortInfo>,
    pub audio: AudioPlayer,
    pub atlas_cache: AtlasImageCache,

    pub kohada_show: KohadaShow,
    pub saved_shows: Vec<Show>,
    pub setlists: Vec<Setlist>,
    pub active_setlist_id: Option<String>,
    pub show: Show,

    pub active_tab: MainTab,
    pub left_dock_tab: LeftDockTab,
    pub palette_tab: PaletteTab,
    pub palette_sort: PaletteSort,
    pub palette_page: usize,
    pub midi_wizard_tab: MidiWizardTab,

    pub peaks: Vec<f32>,
    pub transients: Vec<f64>,
    pub px_per_sec: f32,
    pub snap_beats: f64,

    pub current_time: f64,
    pub is_playing: bool,
    pub last_tick_time: f64,
    pub fired_event_ids: HashSet<String>,
    pub last_triggered_label: Option<String>,

    pub selected_event_id: Option<String>,
    pub clipboard_event: Option<ShowEvent>,
    pub hover_preview: Option<(String, Option<SpriteRect>)>,

    pub show_theme_picker: bool,
    pub show_midi_picker: bool,
    pub show_preflight_modal: bool,
    pub show_cue_sheet_modal: bool,

    pub paired_midi_keys: HashSet<String>,
    pub toast: Option<(String, Instant)>,
    pub focus_handle: FocusHandle,
}

impl StudioApp {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let storage = Storage::discover();
        let config = storage.load_config();
        let theme = get_theme(config.ui_theme.as_deref().unwrap_or("kohada-default"));

        let midi = KohadaMidiEngine::new();
        if let Some(ref map) = config.midi_map {
            midi.set_midi_map(map.clone());
        }
        let midi_outputs = midi.list_outputs();
        midi.auto_select_best_output(config.midi_port_name.as_deref());

        let kohada_show = default_asset_path_if_exists(&config)
            .and_then(|p| {
                parse_kohada_show_asset(
                    &p,
                    config.prefer_latest_user_atlas,
                    config.kohada_atlas_override_path.as_deref(),
                )
                .ok()
            })
            .unwrap_or_else(KohadaShow::fallback);
        midi.set_page_count(kohada_show.pages.len());

        let saved_shows = storage.list_shows();
        let setlists = storage.list_setlists();
        let active_setlist_id = setlists.first().map(|s| s.id.clone());

        let audio = AudioPlayer::new();
        let mut initial_show = saved_shows.first().cloned().unwrap_or_else(Show::empty);
        initial_show = initial_show.normalize();

        let mut peaks = Vec::new();
        let mut transients = Vec::new();
        if !initial_show.audio_path.is_empty() && Path::new(&initial_show.audio_path).exists() {
            audio.load(&initial_show.audio_path, initial_show.duration);
            if let Ok(analysis) = analyze_audio_file(Path::new(&initial_show.audio_path), 160) {
                peaks = analysis.peaks;
                transients = analysis.transients;
                if initial_show.duration <= 0.0 {
                    initial_show.duration = analysis.duration;
                }
            }
        }

        let focus_handle = cx.focus_handle();

        // Start 60Hz playback sync loop
        cx.spawn(async move |this, cx| loop {
            cx.background_executor()
                .timer(Duration::from_millis(16))
                .await;
            let keep_going = this.update(cx, |app, cx| {
                app.on_frame_tick(cx);
            });
            if keep_going.is_err() {
                break;
            }
        })
        .detach();

        Self {
            storage,
            config,
            theme,
            midi,
            midi_outputs,
            audio,
            atlas_cache: AtlasImageCache::default(),
            kohada_show,
            saved_shows,
            setlists,
            active_setlist_id,
            show: initial_show,
            active_tab: MainTab::Editor,
            left_dock_tab: LeftDockTab::Palette,
            palette_tab: PaletteTab::Cues,
            palette_sort: PaletteSort::ByGroup,
            palette_page: 0,
            midi_wizard_tab: MidiWizardTab::Core,
            peaks,
            transients,
            px_per_sec: 16.0,
            snap_beats: 1.0,
            current_time: 0.0,
            is_playing: false,
            last_tick_time: 0.0,
            fired_event_ids: HashSet::new(),
            last_triggered_label: None,
            selected_event_id: None,
            clipboard_event: None,
            hover_preview: None,
            show_theme_picker: false,
            show_midi_picker: false,
            show_preflight_modal: false,
            show_cue_sheet_modal: false,
            paired_midi_keys: HashSet::new(),
            toast: None,
            focus_handle,
        }
    }

    pub fn toast(&mut self, msg: impl Into<String>, cx: &mut Context<Self>) {
        self.toast = Some((msg.into(), Instant::now() + Duration::from_secs(3)));
        cx.notify();
    }

    fn on_frame_tick(&mut self, cx: &mut Context<Self>) {
        let mut dirty = false;
        if let Some((_, exp)) = self.toast {
            if Instant::now() >= exp {
                self.toast = None;
                dirty = true;
            }
        }

        if self.is_playing {
            let now_t = self.audio.current_time();
            let prev_t = self.last_tick_time;
            self.current_time = now_t;
            self.last_tick_time = now_t;

            // Trigger any events in (prev_t, now_t]
            let sorted = sort_show_events(&self.show.events);
            for ev in sorted {
                if !self.fired_event_ids.contains(&ev.id)
                    && ev.time <= now_t + 0.015
                    && ev.time >= prev_t - 0.12
                {
                    self.fired_event_ids.insert(ev.id.clone());
                    self.midi.trigger_event(&ev, self.config.send_go_after_tile);
                    self.last_triggered_label = Some(ev.label.clone());
                }
            }

            if self.show.duration > 0.0 && now_t >= self.show.duration {
                self.stop_playback(cx);
            }
            dirty = true;
        }

        if dirty {
            cx.notify();
        }
    }

    pub fn toggle_play_pause(&mut self, cx: &mut Context<Self>) {
        if self.show.audio_path.is_empty() {
            self.toast("Import an audio track first to play", cx);
            return;
        }
        if self.is_playing {
            self.audio.pause();
            self.is_playing = false;
            self.midi.release_all_holds();
        } else {
            self.fired_event_ids.clear();
            // Mark events strictly before playhead as already fired
            for ev in &self.show.events {
                if ev.time < self.current_time - 0.02 {
                    self.fired_event_ids.insert(ev.id.clone());
                }
            }
            self.last_tick_time = self.current_time;
            self.audio.play();
            self.is_playing = true;
        }
        cx.notify();
    }

    pub fn stop_playback(&mut self, cx: &mut Context<Self>) {
        self.audio.stop();
        self.is_playing = false;
        self.current_time = 0.0;
        self.last_tick_time = 0.0;
        self.fired_event_ids.clear();
        self.midi.release_all_holds();
        cx.notify();
    }

    pub fn seek_to(&mut self, sec: f64, cx: &mut Context<Self>) {
        let clamped = if self.show.duration > 0.0 {
            sec.clamp(0.0, self.show.duration)
        } else {
            sec.max(0.0)
        };
        self.current_time = clamped;
        self.last_tick_time = clamped;
        self.fired_event_ids.clear();
        for ev in &self.show.events {
            if ev.time < clamped - 0.02 {
                self.fired_event_ids.insert(ev.id.clone());
            }
        }
        self.audio.seek(clamped);
        cx.notify();
    }

    pub fn snap_time(&self, t: f64) -> f64 {
        if self.snap_beats <= 0.0 || self.show.bpm <= 0.0 {
            return (t.max(0.0) * 100.0).round() / 100.0;
        }
        let step = (60.0 / self.show.bpm) * self.snap_beats;
        ((t.max(0.0) / step).round() * step * 1000.0).round() / 1000.0
    }

    pub fn commit_events_to_active_item(&mut self) {
        self.show.events = sort_show_events(&self.show.events);
        let events = self.show.events.clone();
        let sections = self.show.sections.clone();
        let bpm = self.show.bpm;
        let duration = self.show.duration;
        let tracks = self.show.tracks.clone();
        if let Some(it) = self.show.active_item_mut() {
            it.events = events;
            it.sections = sections;
            it.bpm = bpm;
            it.duration = duration;
            it.tracks = tracks;
        }
    }

    pub fn add_event_at_playhead(&mut self, ev: ShowEvent, cx: &mut Context<Self>) {
        let id = ev.id.clone();
        self.midi.trigger_event(&ev, self.config.send_go_after_tile);
        self.show.events.push(ev);
        self.commit_events_to_active_item();
        self.selected_event_id = Some(id);
        cx.notify();
    }

    pub fn insert_cue(&mut self, page: usize, slot: usize, cx: &mut Context<Self>) {
        let Some(cue) = self.kohada_show.find_cue(page, slot).cloned() else {
            return;
        };
        let rm = ROW_META.get(cue.row).unwrap_or(&ROW_META[0]);
        let t = self.snap_time(self.current_time);
        let ev = ShowEvent {
            id: format!("evt_cue_{}", now_millis()),
            kind: "cue".into(),
            lane: "cues".into(),
            label: cue.name.clone(),
            color: format!("#{:06x}", rm.hex),
            time: t,
            duration: 2.0,
            page: Some(page),
            slot: Some(slot),
            category: Some(cue.category.clone()),
            hit_index: None,
            accent_index: None,
            color_index: None,
            fade_index: None,
            fade_override: None,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: Some(cue.fade_beats),
            delay_spread: Some(cue.delay_spread),
        };
        self.add_event_at_playhead(ev, cx);
        self.toast(format!("Inserted cue \"{}\" at {:.2}s", cue.name, t), cx);
    }

    pub fn insert_hit(&mut self, page: usize, hit_index: usize, cx: &mut Context<Self>) {
        let Some(hit) = self.kohada_show.find_hit(page, hit_index).cloned() else {
            return;
        };
        let t = self.snap_time(self.current_time);
        let ev = ShowEvent {
            id: format!("evt_hit_{}", now_millis()),
            kind: "hit".into(),
            lane: "hits".into(),
            label: hit.name.clone(),
            color: "#06b6d4".into(),
            time: t,
            duration: 0.75,
            page: Some(page),
            slot: None,
            category: None,
            hit_index: Some(hit_index),
            accent_index: None,
            color_index: None,
            fade_index: None,
            fade_override: None,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: None,
            delay_spread: None,
        };
        self.add_event_at_playhead(ev, cx);
        self.toast(format!("Inserted HIT \"{}\" at {:.2}s", hit.name, t), cx);
    }

    pub fn insert_color(&mut self, color_index: usize, cx: &mut Context<Self>) {
        let chip = &COLOR_CHIPS[color_index.min(11)];
        let t = self.snap_time(self.current_time);
        let ev = ShowEvent {
            id: format!("evt_col_{}", now_millis()),
            kind: "color".into(),
            lane: "colors".into(),
            label: chip.name.into(),
            color: format!("#{:06x}", chip.hex),
            time: t,
            duration: 1.4,
            page: None,
            slot: None,
            category: None,
            hit_index: None,
            accent_index: None,
            color_index: Some(chip.index),
            fade_index: None,
            fade_override: None,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: None,
            delay_spread: None,
        };
        self.add_event_at_playhead(ev, cx);
        self.toast(format!("Inserted Color {} at {:.2}s", chip.name, t), cx);
    }

    pub fn insert_accent(&mut self, accent_index: usize, cx: &mut Context<Self>) {
        let acc = &ACCENTS[accent_index.min(2)];
        let t = self.snap_time(self.current_time);
        let ev = ShowEvent {
            id: format!("evt_acc_{}", now_millis()),
            kind: "accent".into(),
            lane: "hits".into(),
            label: acc.name.into(),
            color: format!("#{:06x}", acc.hex),
            time: t,
            duration: if acc.is_hold { 0.8 } else { 0.4 },
            page: None,
            slot: None,
            category: None,
            hit_index: None,
            accent_index: Some(acc.index),
            color_index: None,
            fade_index: None,
            fade_override: None,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: None,
            delay_spread: None,
        };
        self.add_event_at_playhead(ev, cx);
        self.toast(format!("Inserted {} at {:.2}s", acc.name, t), cx);
    }

    pub fn insert_fx(&mut self, kind: &str, idx_or_val: usize, cx: &mut Context<Self>) {
        let t = self.snap_time(self.current_time);
        let ts = now_millis();
        let ev = match kind {
            "fade" => ShowEvent {
                id: format!("evt_fade_{}", ts),
                kind: "fade".into(),
                lane: "fx".into(),
                label: format!("Fade: {}", FADE_PRESETS[idx_or_val.min(3)].1),
                color: "#8b5cf6".into(),
                time: t,
                duration: 0.7,
                page: None, slot: None, category: None, hit_index: None, accent_index: None,
                color_index: None, fade_index: Some(idx_or_val.min(3)), fade_override: None,
                speed_index: None, mute_index: None, master_value: None, bpm: None, taps: None,
                fade_beats: None, delay_spread: None,
            },
            "speed" => ShowEvent {
                id: format!("evt_spd_{}", ts),
                kind: "speed".into(),
                lane: "fx".into(),
                label: format!("Speed {}", SPEED_PRESETS[idx_or_val.min(2)]),
                color: "#6366f1".into(),
                time: t,
                duration: 0.9,
                page: None, slot: None, category: None, hit_index: None, accent_index: None,
                color_index: None, fade_index: None, fade_override: None,
                speed_index: Some(idx_or_val.min(2)), mute_index: None, master_value: None,
                bpm: None, taps: None, fade_beats: None, delay_spread: None,
            },
            "master" => ShowEvent {
                id: format!("evt_gm_{}", ts),
                kind: "master".into(),
                lane: "fx".into(),
                label: format!("Master {}%", idx_or_val.min(100)),
                color: "#10b981".into(),
                time: t,
                duration: 0.9,
                page: None, slot: None, category: None, hit_index: None, accent_index: None,
                color_index: None, fade_index: None, fade_override: None, speed_index: None,
                mute_index: None, master_value: Some(idx_or_val.min(100) as u8), bpm: None,
                taps: None, fade_beats: None, delay_spread: None,
            },
            "mute" => ShowEvent {
                id: format!("evt_mute_{}", ts),
                kind: "mute".into(),
                lane: "fx".into(),
                label: GROUP_MUTES[idx_or_val.min(3)].into(),
                color: "#f59e0b".into(),
                time: t,
                duration: 0.6,
                page: None, slot: None, category: None, hit_index: None, accent_index: None,
                color_index: None, fade_index: None, fade_override: None, speed_index: None,
                mute_index: Some(idx_or_val.min(3)), master_value: None, bpm: None, taps: None,
                fade_beats: None, delay_spread: None,
            },
            "release" => ShowEvent {
                id: format!("evt_rel_{}", ts),
                kind: "release".into(),
                lane: "fx".into(),
                label: "RELEASE ALL".into(),
                color: "#ef4444".into(),
                time: t,
                duration: 0.7,
                page: None, slot: None, category: None, hit_index: None, accent_index: None,
                color_index: None, fade_index: None, fade_override: None, speed_index: None,
                mute_index: None, master_value: None, bpm: None, taps: None,
                fade_beats: None, delay_spread: None,
            },
            _ => return,
        };
        let lbl = ev.label.clone();
        self.add_event_at_playhead(ev, cx);
        self.toast(format!("Inserted {} at {:.2}s", lbl, t), cx);
    }

    pub fn insert_macro(&mut self, macro_id: &str, cx: &mut Context<Self>) {
        let t = self.snap_time(self.current_time);
        let new_evts = expand_metal_macro(macro_id, t, self.show.bpm, self.show.duration, &self.kohada_show);
        let count = new_evts.len();
        self.show.events.extend(new_evts);
        self.commit_events_to_active_item();
        self.toast(format!("Stamped macro ({} events) at {:.2}s", count, t), cx);
    }

    pub fn import_audio_dialog(&mut self, cx: &mut Context<Self>) {
        let Some(path) = pick_audio_file() else { return };
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Song")
            .to_string();
        let title = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled Song")
            .to_string();
        let path_str = path.to_string_lossy().into_owned();

        match analyze_audio_file(&path, 160) {
            Ok(analysis) => {
                self.peaks = analysis.peaks;
                self.transients = analysis.transients;
                let song_id = format!("song_{}", now_millis());
                let item = ShowItem {
                    id: song_id.clone(),
                    kind: "song".into(),
                    title: title.clone(),
                    audio_path: path_str.clone(),
                    audio_name: file_name.clone(),
                    duration: analysis.duration,
                    bpm: analysis.bpm,
                    sections: analysis.sections.clone(),
                    events: Vec::new(),
                    markers: Vec::new(),
                    tracks: Some(default_tracks()),
                    break_mode: None,
                    lighting_action: None,
                    notes: None,
                };
                if self.show.items.is_empty() {
                    self.show.title = title.clone();
                }
                self.show.items.push(item);
                self.show.active_item_id = Some(song_id);
                self.show.sync_top_level_from_active();
                self.audio.load(&path, analysis.duration);
                self.current_time = 0.0;
                self.is_playing = false;
                self.toast(
                    format!("Loaded {} ({:.0} BPM, {} sections)", file_name, analysis.bpm, analysis.sections.len()),
                    cx,
                );
            }
            Err(err) => {
                self.toast(format!("Audio decode error: {}", err), cx);
            }
        }
    }

    pub fn import_sections_dialog(&mut self, cx: &mut Context<Self>) {
        let Some((_, txt)) = pick_sections_file() else { return };
        match parse_external_sections(&txt, self.show.duration) {
            Ok((bpm_opt, sections)) => {
                let n = sections.len();
                self.show.sections = sections;
                if let Some(b) = bpm_opt {
                    self.show.bpm = b;
                }
                self.commit_events_to_active_item();
                self.toast(format!("Imported {} song sections", n), cx);
            }
            Err(err) => self.toast(format!("Section import failed: {}", err), cx),
        }
    }

    pub fn import_show_plan_dialog(&mut self, cx: &mut Context<Self>) {
        let Some((_, txt)) = pick_show_plan_file() else { return };
        match parse_show_plan(&txt, &self.kohada_show) {
            Ok(plan) => {
                if let Some(t) = plan.title {
                    self.show.title = t;
                }
                if let Some(b) = plan.bpm {
                    self.show.bpm = b;
                }
                if let Some(d) = plan.duration {
                    if self.show.duration <= 0.0 {
                        self.show.duration = d;
                    }
                }
                if !plan.sections.is_empty() {
                    self.show.sections = plan.sections;
                }
                if !plan.markers.is_empty() {
                    self.show.markers = plan.markers;
                }
                let count = plan.events.len();
                self.show.events = plan.events;
                if let Some(ap) = plan.audio_path {
                    if Path::new(&ap).exists() {
                        self.show.audio_path = ap.clone();
                        self.show.audio_name = plan.audio_name.unwrap_or_default();
                        self.audio.load(&ap, self.show.duration);
                        if let Ok(an) = analyze_audio_file(Path::new(&ap), 160) {
                            self.peaks = an.peaks;
                            self.transients = an.transients;
                            self.show.duration = an.duration;
                        }
                    }
                }
                self.commit_events_to_active_item();
                self.toast(format!("Imported show plan ({} events)", count), cx);
            }
            Err(err) => self.toast(format!("Plan import failed: {}", err), cx),
        }
    }

    pub fn auto_plan_show(&mut self, cx: &mut Context<Self>) {
        if self.show.sections.is_empty() {
            self.toast("Import an audio track or sections first", cx);
            return;
        }
        let generated = generate_auto_show_plan(
            &self.show.sections,
            self.show.bpm,
            self.show.duration,
            &self.kohada_show,
        );
        let n = generated.len();
        self.show.events = generated;
        self.commit_events_to_active_item();
        self.toast(format!("Auto-planned {} Kohada LX lighting events", n), cx);
    }

    pub fn save_current_show(&mut self, cx: &mut Context<Self>) {
        self.commit_events_to_active_item();
        match self.storage.save_show(&mut self.show) {
            Ok(()) => {
                self.saved_shows = self.storage.list_shows();
                self.toast(format!("Saved show \"{}\"", self.show.title), cx);
            }
            Err(e) => self.toast(format!("Save failed: {}", e), cx),
        }
    }

    pub fn export_kshow(&mut self, cx: &mut Context<Self>) {
        self.commit_events_to_active_item();
        match save_kshow_dialog(&self.show) {
            Ok(Some(p)) => self.toast(format!("Exported {}", p.display()), cx),
            Ok(None) => {}
            Err(e) => self.toast(format!("Export failed: {}", e), cx),
        }
    }

    pub fn export_midi(&mut self, cx: &mut Context<Self>) {
        self.commit_events_to_active_item();
        let bytes = build_midi_file_bytes(&self.show, &self.midi.midi_map());
        match save_midi_dialog(&self.show.title, &bytes) {
            Ok(Some(p)) => self.toast(format!("Exported MIDI {}", p.display()), cx),
            Ok(None) => {}
            Err(e) => self.toast(format!("MIDI export failed: {}", e), cx),
        }
    }

    pub fn load_show(&mut self, show: Show, switch_to_editor: bool, cx: &mut Context<Self>) {
        self.stop_playback(cx);
        self.show = show.normalize();
        self.selected_event_id = None;
        self.peaks.clear();
        self.transients.clear();
        if !self.show.audio_path.is_empty() && Path::new(&self.show.audio_path).exists() {
            self.audio.load(&self.show.audio_path, self.show.duration);
            if let Ok(an) = analyze_audio_file(Path::new(&self.show.audio_path), 160) {
                self.peaks = an.peaks;
                self.transients = an.transients;
                if self.show.duration <= 0.0 {
                    self.show.duration = an.duration;
                }
            }
        }
        if switch_to_editor {
            self.active_tab = MainTab::Editor;
        }
        cx.notify();
    }

    pub fn select_show_item(&mut self, item_id: &str, cx: &mut Context<Self>) {
        self.stop_playback(cx);
        self.show.active_item_id = Some(item_id.to_string());
        self.show.sync_top_level_from_active();
        self.selected_event_id = None;
        self.peaks.clear();
        if !self.show.audio_path.is_empty() && Path::new(&self.show.audio_path).exists() {
            self.audio.load(&self.show.audio_path, self.show.duration);
            if let Ok(an) = analyze_audio_file(Path::new(&self.show.audio_path), 160) {
                self.peaks = an.peaks;
                self.transients = an.transients;
            }
        }
        cx.notify();
    }

    pub fn load_kohada_asset_dialog(&mut self, cx: &mut Context<Self>) {
        let Some(path) = pick_kohada_asset_file() else { return };
        match parse_kohada_show_asset(
            &path,
            self.config.prefer_latest_user_atlas,
            self.config.kohada_atlas_override_path.as_deref(),
        ) {
            Ok(ks) => {
                self.atlas_cache.clear();
                self.config.kohada_asset_path = Some(path.to_string_lossy().into_owned());
                let _ = self.storage.save_config(&self.config);
                self.midi.set_page_count(ks.pages.len());
                let name = ks.show_name.clone();
                let count = ks.atlas_info.total_resolved_sprites;
                self.kohada_show = ks;
                self.palette_page = 0;
                self.toast(format!("Loaded {} ({} diagram sprites)", name, count), cx);
            }
            Err(e) => self.toast(format!("Asset parse failed: {}", e), cx),
        }
    }

    pub fn load_atlas_override_dialog(&mut self, cx: &mut Context<Self>) {
        let Some(path) = pick_kohada_atlas_file() else { return };
        self.config.kohada_atlas_override_path = Some(path.to_string_lossy().into_owned());
        let _ = self.storage.save_config(&self.config);
        self.reload_kohada_asset(cx);
    }

    pub fn reload_kohada_asset(&mut self, cx: &mut Context<Self>) {
        let Some(path) = default_asset_path_if_exists(&self.config) else {
            self.toast("No KohadaShow .asset configured yet", cx);
            return;
        };
        match parse_kohada_show_asset(
            &path,
            self.config.prefer_latest_user_atlas,
            self.config.kohada_atlas_override_path.as_deref(),
        ) {
            Ok(ks) => {
                self.atlas_cache.clear();
                let count = ks.atlas_info.total_resolved_sprites;
                self.kohada_show = ks;
                self.toast(format!("Reloaded Kohada asset ({} sprites)", count), cx);
            }
            Err(e) => self.toast(format!("Reload failed: {}", e), cx),
        }
    }

    pub fn set_theme(&mut self, id: &str, cx: &mut Context<Self>) {
        self.theme = get_theme(id);
        self.config.ui_theme = Some(self.theme.id.to_string());
        let _ = self.storage.save_config(&self.config);
        self.show_theme_picker = false;
        cx.notify();
    }

    pub fn select_midi_port(&mut self, name: &str, cx: &mut Context<Self>) {
        if self.midi.select_output_by_name(name) {
            self.config.midi_port_name = Some(name.to_string());
            let _ = self.storage.save_config(&self.config);
            self.show_midi_picker = false;
            self.toast(format!("Connected MIDI: {}", name), cx);
        } else {
            self.toast(format!("Failed to connect MIDI port {}", name), cx);
        }
    }

    pub fn refresh_midi_ports(&mut self, cx: &mut Context<Self>) {
        self.midi_outputs = self.midi.list_outputs();
        self.toast(format!("Found {} MIDI output port(s)", self.midi_outputs.len()), cx);
    }

    pub fn delete_selected_event(&mut self, cx: &mut Context<Self>) {
        if let Some(ref id) = self.selected_event_id.clone() {
            self.show.events.retain(|e| &e.id != id);
            self.selected_event_id = None;
            self.commit_events_to_active_item();
            cx.notify();
        }
    }

    pub fn duplicate_selected_event(&mut self, cx: &mut Context<Self>) {
        if let Some(ref id) = self.selected_event_id.clone() {
            if let Some(mut ev) = self.show.events.iter().find(|e| &e.id == id).cloned() {
                ev.id = format!("evt_dup_{}", now_millis());
                ev.time = (ev.time + 0.5).min(self.show.duration.max(ev.time + 0.5));
                let new_id = ev.id.clone();
                self.show.events.push(ev);
                self.commit_events_to_active_item();
                self.selected_event_id = Some(new_id);
                cx.notify();
            }
        }
    }

    pub fn snap_selected_to_playhead(&mut self, cx: &mut Context<Self>) {
        if let Some(ref id) = self.selected_event_id.clone() {
            let t = self.snap_time(self.current_time);
            if let Some(ev) = self.show.events.iter_mut().find(|e| &e.id == id) {
                ev.time = t;
            }
            self.commit_events_to_active_item();
            cx.notify();
        }
    }

    pub fn live_stage_state(&self) -> LiveStageState {
        compute_live_stage_state(&self.show.events, self.current_time, &self.kohada_show)
    }

    pub fn cue_transitions(&self) -> HashMap<String, TransitionInfo> {
        compute_cue_transitions(&self.show.events, self.show.bpm, &self.kohada_show)
    }

    pub fn validation_report(&self) -> ValidationReport {
        validate_show(&self.show, &self.kohada_show)
    }

    pub fn apply_fix(&mut self, issue_id: &str, cx: &mut Context<Self>) {
        let rep = self.validation_report();
        if let Some(issue) = rep.issues.iter().find(|i| i.id == issue_id) {
            self.show.events = apply_preflight_fix(&self.show.events, self.show.duration, issue);
            self.commit_events_to_active_item();
            self.toast(format!("Applied fix: {}", issue.title), cx);
        }
    }

    pub fn create_new_setlist(&mut self, cx: &mut Context<Self>) {
        let ts = now_millis();
        let mut sl = Setlist {
            id: format!("setlist_{}", ts),
            title: format!("Setlist {}", self.setlists.len() + 1),
            entries: Vec::new(),
            updated_at: ts,
        };
        let _ = self.storage.save_setlist(&mut sl);
        self.active_setlist_id = Some(sl.id.clone());
        self.setlists.insert(0, sl);
        self.toast("Created new setlist", cx);
    }

    pub fn add_show_to_active_setlist(&mut self, show: &Show, cx: &mut Context<Self>) {
        let Some(ref sl_id) = self.active_setlist_id.clone() else {
            self.create_new_setlist(cx);
            return;
        };
        if let Some(sl) = self.setlists.iter_mut().find(|s| &s.id == sl_id) {
            sl.entries.push(SetlistEntry {
                id: format!("sle_{}", now_millis()),
                kind: "show".into(),
                show_id: Some(show.id.clone()),
                title: show.title.clone(),
                duration: show.duration,
                auto_advance: true,
                lighting_action: None,
            });
            let _ = self.storage.save_setlist(sl);
            self.toast(format!("Added \"{}\" to setlist", show.title), cx);
        }
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, _window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        let ctrl = event.keystroke.modifiers.control || event.keystroke.modifiers.platform;
        match (ctrl, key) {
            (false, "space") => self.toggle_play_pause(cx),
            (false, "delete") | (false, "backspace") => self.delete_selected_event(cx),
            (false, "s") => self.snap_selected_to_playhead(cx),
            (true, "s") => self.save_current_show(cx),
            (true, "d") => self.duplicate_selected_event(cx),
            (true, "c") => {
                if let Some(ref id) = self.selected_event_id {
                    self.clipboard_event = self.show.events.iter().find(|e| &e.id == id).cloned();
                    self.toast("Copied selected event", cx);
                }
            }
            (true, "v") => {
                if let Some(mut ev) = self.clipboard_event.clone() {
                    ev.id = format!("evt_paste_{}", now_millis());
                    ev.time = self.snap_time(self.current_time);
                    let new_id = ev.id.clone();
                    self.show.events.push(ev);
                    self.commit_events_to_active_item();
                    self.selected_event_id = Some(new_id);
                    self.toast("Pasted event at playhead", cx);
                }
            }
            _ => {}
        }
    }
}

pub fn fmt_time(sec: f64) -> String {
    if !sec.is_finite() || sec < 0.0 {
        return "0:00".to_string();
    }
    let m = (sec / 60.0).floor() as u64;
    let s = (sec % 60.0).floor() as u64;
    format!("{}:{:02}", m, s)
}

pub fn fmt_time_ms(sec: f64) -> String {
    if !sec.is_finite() || sec < 0.0 {
        return "0:00.00".to_string();
    }
    let m = (sec / 60.0).floor() as u64;
    let s = (sec % 60.0).floor() as u64;
    let cs = ((sec - sec.floor()) * 100.0).floor() as u64;
    format!("{}:{:02}.{:02}", m, s, cs)
}

impl Render for StudioApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme;
        let main_body = match self.active_tab {
            MainTab::Editor => {
                let left_dock = div()
                    .w(px(332.0))
                    .h_full()
                    .flex_shrink_0()
                    .flex()
                    .flex_col()
                    .bg(c(t.bg1))
                    .border_r_1()
                    .border_color(c(t.border))
                    .child(
                        div()
                            .h(px(34.0))
                            .flex()
                            .items_center()
                            .px_2()
                            .gap_1()
                            .bg(c(t.bg_sub))
                            .border_b_1()
                            .border_color(c(t.border))
                            .child(dock_tab_btn(
                                "dock-palette",
                                "Light Palette",
                                self.left_dock_tab == LeftDockTab::Palette,
                                t,
                                cx.listener(|app, _, _, cx| {
                                    app.left_dock_tab = LeftDockTab::Palette;
                                    cx.notify();
                                }),
                            ))
                            .child(dock_tab_btn(
                                "dock-show",
                                "Show Designer",
                                self.left_dock_tab == LeftDockTab::Show,
                                t,
                                cx.listener(|app, _, _, cx| {
                                    app.left_dock_tab = LeftDockTab::Show;
                                    cx.notify();
                                }),
                            )),
                    )
                    .child(div().flex_1().min_h_0().overflow_hidden().child(
                        match self.left_dock_tab {
                            LeftDockTab::Palette => light_palette::render_light_palette(self, window, cx).into_any_element(),
                            LeftDockTab::Show => show_panel::render_show_panel(self, cx).into_any_element(),
                        },
                    ));

                div()
                    .flex_1()
                    .min_h_0()
                    .flex()
                    .flex_row()
                    .overflow_hidden()
                    .child(left_dock)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .h_full()
                            .overflow_hidden()
                            .child(timeline::render_timeline(self, cx)),
                    )
                    .into_any_element()
            }
            MainTab::Launcher => launcher::render_launcher(self, cx).into_any_element(),
            MainTab::Setlist => setlist::render_setlist(self, cx).into_any_element(),
            MainTab::MidiSetup => midi_setup::render_midi_setup(self, cx).into_any_element(),
        };

        let mut root = div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .bg(c(t.bg0))
            .text_color(c(t.text0))
            .track_focus(&self.focus_handle)
            .on_key_down(cx.listener(Self::handle_key_down))
            .child(title_bar::render_title_bar(self, cx))
            .child(main_body);

        // Popovers & Modals
        if self.show_theme_picker {
            root = root.child(title_bar::render_theme_popover(self, cx));
        }
        if self.show_midi_picker {
            root = root.child(title_bar::render_midi_popover(self, cx));
        }
        if self.show_preflight_modal {
            root = root.child(modals::render_preflight_modal(self, cx));
        }
        if self.show_cue_sheet_modal {
            root = root.child(modals::render_cue_sheet_modal(self, cx));
        }

        // Toast Banner
        if let Some((ref msg, _)) = self.toast {
            root = root.child(
                div()
                    .absolute()
                    .bottom_4()
                    .right_4()
                    .px_3()
                    .py_2()
                    .rounded_md()
                    .bg(c(t.bg2))
                    .border_1()
                    .border_color(with_alpha(t.accent, 0xaa))
                    .text_xs()
                    .text_color(c(t.text0))
                    .child(msg.clone()),
            );
        }

        root
    }
}

fn dock_tab_btn(
    id: &'static str,
    label: &'static str,
    active: bool,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2()
        .py_1()
        .rounded_sm()
        .text_xs()
        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .cursor_pointer()
        .bg(if active { c(t.bg2) } else { with_alpha(t.bg0, 0x00) })
        .text_color(if active { c(t.accent) } else { c(t.text1) })
        .on_click(on_click)
        .child(label)
}
