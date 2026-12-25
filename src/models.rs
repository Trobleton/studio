use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default = "default_true")]
    pub send_go_after_tile: bool,
    #[serde(default = "default_true")]
    pub prefer_latest_user_atlas: bool,
    #[serde(default)]
    pub kohada_asset_path: Option<String>,
    #[serde(default)]
    pub kohada_atlas_override_path: Option<String>,
    #[serde(default)]
    pub midi_port_name: Option<String>,
    #[serde(default)]
    pub ui_theme: Option<String>,
    #[serde(default)]
    pub midi_map: Option<MidiMap>,
}

fn default_true() -> bool {
    true
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            send_go_after_tile: true,
            prefer_latest_user_atlas: true,
            kohada_asset_path: None,
            kohada_atlas_override_path: None,
            midi_port_name: None,
            ui_theme: Some("kohada-default".to_string()),
            midi_map: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiMap {
    #[serde(default)]
    pub channel: u8,
    pub tiles: Vec<u8>,
    pub hits: Vec<u8>,
    pub go: u8,
    pub direct: u8,
    pub release_all: u8,
    pub page_prev: u8,
    pub page_next: u8,
    pub tap: u8,
    pub sync: u8,
    pub clear_queue: u8,
    pub accents: Vec<u8>,
    pub mutes: Vec<u8>,
    pub colors: Vec<u8>,
    pub fades: Vec<u8>,
    pub speeds: Vec<u8>,
    #[serde(rename = "masterCC")]
    pub master_cc: u8,
}

impl Default for MidiMap {
    fn default() -> Self {
        Self {
            channel: 0,
            tiles: (0..32).collect(),
            hits: (32..40).collect(),
            go: 40,
            direct: 41,
            release_all: 42,
            page_prev: 43,
            page_next: 44,
            tap: 45,
            sync: 46,
            clear_queue: 47,
            accents: vec![48, 49, 50],
            mutes: vec![52, 53, 54, 55],
            colors: (60..72).collect(),
            fades: vec![72, 73, 74, 75],
            speeds: vec![76, 77, 78],
            master_cc: 7,
        }
    }
}

#[derive(Debug, Clone)]
pub struct MidiPortInfo {
    pub index: usize,
    pub name: String,
    pub is_loop_midi: bool,
}

#[derive(Debug, Clone)]
pub struct MidiLogEntry {
    pub timestamp: String,
    pub kind: String,
    pub detail: String,
    pub label: String,
    pub sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpriteRect {
    pub guid: String,
    pub x: u32,
    pub y_top: u32,
    pub width: u32,
    pub height: u32,
    pub atlas_w: u32,
    pub atlas_h: u32,
    #[serde(default)]
    pub v: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KohadaCue {
    pub page: usize,
    pub slot: usize,
    pub row: usize,
    pub col: usize,
    pub category: String,
    pub cue_id: String,
    pub name: String,
    pub empty: bool,
    #[serde(default = "default_fade_beats")]
    pub fade_beats: f64,
    #[serde(default)]
    pub delay_spread: f64,
    #[serde(default)]
    pub dark_move: bool,
    #[serde(default)]
    pub sequence_step_beats: Vec<f64>,
    #[serde(default)]
    pub sequence_total_beats: f64,
    #[serde(default = "default_true")]
    pub sequence_loop: bool,
    #[serde(default = "default_hold_mode")]
    pub play_mode: String,
    #[serde(default)]
    pub cue_strobe_hz: f64,
    #[serde(default = "default_one")]
    pub cue_gain: f64,
    #[serde(default)]
    pub rhythm: i32,
    #[serde(default)]
    pub rhythm_beats: f64,
    #[serde(default)]
    pub rhythm_depth: f64,
    #[serde(default)]
    pub par_breath_beats: f64,
    #[serde(default)]
    pub laser_pan_swing: bool,
    #[serde(default)]
    pub laser_multicolor: bool,
    #[serde(default)]
    pub behavior_summary: String,
    #[serde(default)]
    pub sprite: Option<SpriteRect>,
}

fn default_fade_beats() -> f64 {
    4.0
}
fn default_one() -> f64 {
    1.0
}
fn default_hold_mode() -> String {
    "hold".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KohadaHit {
    pub page: usize,
    pub index: usize,
    pub cue_id: String,
    pub name: String,
    pub empty: bool,
    #[serde(default)]
    pub fade_beats: f64,
    #[serde(default)]
    pub delay_spread: f64,
    #[serde(default)]
    pub sprite: Option<SpriteRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KohadaPage {
    pub index: usize,
    pub name: String,
    pub cues: Vec<KohadaCue>,
    pub hits: Vec<KohadaHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserAtlasEntry {
    pub path: String,
    pub guid: String,
    pub mtime_ms: u64,
    pub sprite_count: usize,
    pub folder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AtlasInfo {
    pub mode: String,
    pub active_atlas_path: Option<String>,
    pub active_atlas_mtime_ms: Option<u64>,
    pub override_path: Option<String>,
    pub prefer_latest_user_atlas: bool,
    pub matched_preferred_sprites: usize,
    pub total_resolved_sprites: usize,
    pub available_user_atlases: Vec<UserAtlasEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KohadaShow {
    pub source_path: String,
    pub show_name: String,
    pub pages: Vec<KohadaPage>,
    #[serde(default)]
    pub atlases: HashMap<String, String>,
    #[serde(default)]
    pub atlas_info: AtlasInfo,
}

impl KohadaShow {
    pub fn fallback() -> Self {
        let row_names = ["AMBIENT", "BUILD", "DROP", "GROOVE"];
        let pages = (0..4)
            .map(|p| {
                let cues = (0..32)
                    .map(|s| {
                        let row = s / 8;
                        let col = s % 8;
                        KohadaCue {
                            page: p,
                            slot: s,
                            row,
                            col,
                            category: row_names[row].to_string(),
                            cue_id: format!("P{}_C{}", p + 1, s + 1),
                            name: format!("{} {}", row_names[row], col + 1),
                            empty: false,
                            fade_beats: 4.0,
                            delay_spread: 0.0,
                            dark_move: false,
                            sequence_step_beats: vec![],
                            sequence_total_beats: 0.0,
                            sequence_loop: true,
                            play_mode: "hold".to_string(),
                            cue_strobe_hz: 0.0,
                            cue_gain: 1.0,
                            rhythm: 0,
                            rhythm_beats: 0.0,
                            rhythm_depth: 0.0,
                            par_breath_beats: 0.0,
                            laser_pan_swing: false,
                            laser_multicolor: false,
                            behavior_summary: "Static hold look".to_string(),
                            sprite: None,
                        }
                    })
                    .collect();
                let hits = (0..8)
                    .map(|h| KohadaHit {
                        page: p,
                        index: h,
                        cue_id: format!("P{}_H{}", p + 1, h + 1),
                        name: format!("HIT {}", h + 1),
                        empty: false,
                        fade_beats: 0.0,
                        delay_spread: 0.0,
                        sprite: None,
                    })
                    .collect();
                KohadaPage {
                    index: p,
                    name: format!("PAGE {}", p + 1),
                    cues,
                    hits,
                }
            })
            .collect();

        Self {
            source_path: String::new(),
            show_name: "Generic Kohada Grid".to_string(),
            pages,
            atlases: HashMap::new(),
            atlas_info: AtlasInfo::default(),
        }
    }

    pub fn find_cue(&self, page: usize, slot: usize) -> Option<&KohadaCue> {
        self.pages.get(page).and_then(|p| p.cues.get(slot))
    }

    pub fn find_hit(&self, page: usize, hit_index: usize) -> Option<&KohadaHit> {
        self.pages.get(page).and_then(|p| p.hits.get(hit_index))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    pub start: f64,
    pub end: f64,
    #[serde(default = "default_section_color")]
    pub color: String,
    #[serde(default)]
    pub energy: Option<u8>,
    #[serde(default)]
    pub feel: Option<String>,
    #[serde(default)]
    pub transition: Option<String>,
    #[serde(default)]
    pub master_pct: Option<u8>,
    #[serde(default)]
    pub color_index: Option<usize>,
    #[serde(default)]
    pub notes: Option<String>,
}

fn default_section_color() -> String {
    "#6366f1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowMarker {
    #[serde(default)]
    pub id: Option<String>,
    pub time: f64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackDef {
    pub id: String,
    pub name: String,
    #[serde(default = "default_track_color")]
    pub color: String,
    #[serde(default)]
    pub locked: bool,
}

fn default_track_color() -> String {
    "#38bdf8".to_string()
}

pub fn default_tracks() -> Vec<TrackDef> {
    vec![
        TrackDef {
            id: "cues".into(),
            name: "Main Cues".into(),
            color: "#38bdf8".into(),
            locked: false,
        },
        TrackDef {
            id: "hits".into(),
            name: "HITs & Accents".into(),
            color: "#06b6d4".into(),
            locked: false,
        },
        TrackDef {
            id: "colors".into(),
            name: "Color Overrides".into(),
            color: "#ec4899".into(),
            locked: false,
        },
        TrackDef {
            id: "fx".into(),
            name: "FX & Master".into(),
            color: "#a855f7".into(),
            locked: false,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowEvent {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "default_lane")]
    pub lane: String,
    #[serde(default)]
    pub label: String,
    #[serde(default = "default_event_color")]
    pub color: String,
    pub time: f64,
    #[serde(default = "default_duration")]
    pub duration: f64,
    #[serde(default)]
    pub page: Option<usize>,
    #[serde(default)]
    pub slot: Option<usize>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub hit_index: Option<usize>,
    #[serde(default)]
    pub accent_index: Option<usize>,
    #[serde(default)]
    pub color_index: Option<usize>,
    #[serde(default)]
    pub fade_index: Option<usize>,
    #[serde(default)]
    pub fade_override: Option<usize>,
    #[serde(default)]
    pub speed_index: Option<usize>,
    #[serde(default)]
    pub mute_index: Option<usize>,
    #[serde(default)]
    pub master_value: Option<u8>,
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub taps: Option<u8>,
    #[serde(default)]
    pub fade_beats: Option<f64>,
    #[serde(default)]
    pub delay_spread: Option<f64>,
}

fn default_lane() -> String {
    "cues".to_string()
}
fn default_event_color() -> String {
    "#38bdf8".to_string()
}
fn default_duration() -> f64 {
    1.5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowItem {
    pub id: String,
    #[serde(default = "default_item_kind")]
    pub kind: String, // "song" | "break"
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub audio_path: String,
    #[serde(default)]
    pub audio_name: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default = "default_bpm")]
    pub bpm: f64,
    #[serde(default)]
    pub sections: Vec<SongSection>,
    #[serde(default)]
    pub events: Vec<ShowEvent>,
    #[serde(default)]
    pub markers: Vec<ShowMarker>,
    #[serde(default)]
    pub tracks: Option<Vec<TrackDef>>,
    // Break-specific fields
    #[serde(default)]
    pub break_mode: Option<String>, // "timed" | "manual"
    #[serde(default)]
    pub lighting_action: Option<String>, // "release" | "blackout" | "ambient" | "keep"
    #[serde(default)]
    pub notes: Option<String>,
}

fn default_item_kind() -> String {
    "song".to_string()
}
fn default_bpm() -> f64 {
    140.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Show {
    pub id: String,
    #[serde(default = "default_show_title")]
    pub title: String,
    #[serde(default)]
    pub items: Vec<ShowItem>,
    #[serde(default)]
    pub active_item_id: Option<String>,
    // Legacy top-level fields (kept in sync with active song item for 100% compatibility)
    #[serde(default)]
    pub audio_path: String,
    #[serde(default)]
    pub audio_name: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default = "default_bpm")]
    pub bpm: f64,
    #[serde(default)]
    pub sections: Vec<SongSection>,
    #[serde(default)]
    pub events: Vec<ShowEvent>,
    #[serde(default)]
    pub markers: Vec<ShowMarker>,
    #[serde(default)]
    pub tracks: Option<Vec<TrackDef>>,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_show_title() -> String {
    "Untitled Show".to_string()
}

impl Show {
    pub fn empty() -> Self {
        let now = now_millis();
        Self {
            id: format!("show_{}", now),
            title: "Untitled Show".to_string(),
            items: vec![],
            active_item_id: None,
            audio_path: String::new(),
            audio_name: String::new(),
            duration: 0.0,
            bpm: 140.0,
            sections: vec![],
            events: vec![],
            markers: vec![],
            tracks: Some(default_tracks()),
            updated_at: now,
        }
    }

    pub fn normalize(mut self) -> Self {
        if self.items.is_empty() && (!self.audio_path.is_empty() || !self.events.is_empty()) {
            let song_id = format!("song_{}", self.id);
            let title = if !self.title.is_empty() {
                self.title.clone()
            } else {
                self.audio_name.clone()
            };
            let item = ShowItem {
                id: song_id.clone(),
                kind: "song".to_string(),
                title,
                audio_path: self.audio_path.clone(),
                audio_name: self.audio_name.clone(),
                duration: self.duration,
                bpm: self.bpm,
                sections: self.sections.clone(),
                events: crate::importers::migrate_fade_events_to_cues(&self.events),
                markers: self.markers.clone(),
                tracks: self.tracks.clone(),
                break_mode: None,
                lighting_action: None,
                notes: None,
            };
            self.items.push(item);
            self.active_item_id = Some(song_id);
        } else {
            for it in &mut self.items {
                if it.kind == "song" {
                    it.events = crate::importers::migrate_fade_events_to_cues(&it.events);
                }
            }
            if !self.items.is_empty() {
                let valid = self
                    .active_item_id
                    .as_ref()
                    .map(|id| self.items.iter().any(|i| &i.id == id))
                    .unwrap_or(false);
                if !valid {
                    self.active_item_id = Some(self.items[0].id.clone());
                }
            }
        }
        self.sync_top_level_from_active();
        self
    }

    pub fn active_item(&self) -> Option<&ShowItem> {
        let id = self.active_item_id.as_ref()?;
        self.items.iter().find(|i| &i.id == id)
    }

    pub fn active_item_mut(&mut self) -> Option<&mut ShowItem> {
        let id = self.active_item_id.clone()?;
        self.items.iter_mut().find(|i| i.id == id)
    }

    pub fn sync_top_level_from_active(&mut self) {
        if let Some(item) = self.active_item().cloned() {
            if item.kind == "song" {
                self.audio_path = item.audio_path;
                self.audio_name = item.audio_name;
                self.duration = item.duration;
                self.bpm = item.bpm;
                self.sections = item.sections;
                self.events = item.events;
                self.markers = item.markers;
                self.tracks = item.tracks;
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetlistEntry {
    pub id: String,
    #[serde(default = "default_setlist_kind")]
    pub kind: String, // "show" | "break"
    #[serde(default)]
    pub show_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub auto_advance: bool,
    #[serde(default)]
    pub lighting_action: Option<String>,
}

fn default_setlist_kind() -> String {
    "show".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setlist {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub entries: Vec<SetlistEntry>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone)]
pub struct TransitionInfo {
    pub start_time: f64,
    pub end_time: f64,
    pub transition_sec: f64,
    pub fade_beats: f64,
    pub delay_spread: f64,
    pub total_beats: f64,
    pub override_label: Option<&'static str>,
    pub fade_override: Option<usize>,
    pub effective_fade_idx: usize,
    pub play_mode: String,
    pub sequence_sec: f64,
    pub behavior_summary: String,
}

#[derive(Debug, Clone)]
pub struct PreflightIssue {
    pub id: String,
    pub severity: String, // "error" | "warning" | "info"
    pub time: f64,
    pub title: String,
    pub detail: String,
    pub fixable: bool,
    pub fix_kind: Option<String>,
    pub cue_id: Option<String>,
    pub accent_index: Option<usize>,
    pub mute_index: Option<usize>,
}

#[derive(Debug, Clone, Default)]
pub struct ValidationReport {
    pub issues: Vec<PreflightIssue>,
    pub errors: usize,
    pub warnings: usize,
    pub infos: usize,
    pub ok: bool,
}

#[derive(Debug, Clone, Default)]
pub struct LiveStageState {
    pub active_cue_label: Option<String>,
    pub active_cue_category: Option<String>,
    pub active_sprite: Option<SpriteRect>,
    pub active_hit_label: Option<String>,
    pub color_tint: Option<u32>,
    pub color_name: Option<String>,
    pub master_pct: u8,
    pub blackout: bool,
    pub white_house: bool,
    pub strobe: bool,
    pub fade_label: String,
    pub speed_label: String,
}

pub fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
