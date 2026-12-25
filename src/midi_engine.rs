use crate::models::{MidiLogEntry, MidiMap, MidiPortInfo, ShowEvent};
use crate::theme::{COLOR_CHIPS, FADE_PRESETS, SPEED_PRESETS};
use chrono::Local;
use midir::{MidiOutput, MidiOutputConnection};
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const MAX_LOG_ENTRIES: usize = 200;

struct MidiState {
    conn: Option<MidiOutputConnection>,
    selected_port_name: Option<String>,
    midi_map: MidiMap,
    current_page: usize,
    max_page: usize,
    active_fade_index: usize,
    active_holds: HashSet<u8>,
    logs: VecDeque<MidiLogEntry>,
    bpm_generation: u64,
}

#[derive(Clone)]
pub struct KohadaMidiEngine {
    inner: Arc<Mutex<MidiState>>,
}

impl Default for KohadaMidiEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl KohadaMidiEngine {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(MidiState {
                conn: None,
                selected_port_name: None,
                midi_map: MidiMap::default(),
                current_page: 0,
                max_page: 7,
                active_fade_index: 3,
                active_holds: HashSet::new(),
                logs: VecDeque::with_capacity(MAX_LOG_ENTRIES),
                bpm_generation: 0,
            })),
        }
    }

    pub fn list_outputs(&self) -> Vec<MidiPortInfo> {
        let Ok(midi_out) = MidiOutput::new("KohadaShowStudio-Enum") else {
            return Vec::new();
        };
        midi_out
            .ports()
            .iter()
            .enumerate()
            .map(|(index, port)| {
                let name = midi_out.port_name(port).unwrap_or_else(|_| format!("MIDI Port {}", index));
                let lower = name.to_lowercase();
                let is_loop_midi = lower.contains("loopmidi")
                    || lower.contains("kohada")
                    || lower.contains("vrchat")
                    || lower.contains("virtual");
                MidiPortInfo {
                    index,
                    name,
                    is_loop_midi,
                }
            })
            .collect()
    }

    pub fn select_output_by_name(&self, port_name: &str) -> bool {
        let Ok(midi_out) = MidiOutput::new("KohadaShowStudio") else {
            return false;
        };
        let ports = midi_out.ports();
        let target = ports
            .into_iter()
            .find(|p| midi_out.port_name(p).ok().as_deref() == Some(port_name));

        let mut st = self.inner.lock().unwrap();
        st.conn = None;
        st.selected_port_name = None;

        if let Some(port) = target {
            if let Ok(conn) = midi_out.connect(&port, "kohada-out") {
                st.conn = Some(conn);
                st.selected_port_name = Some(port_name.to_string());
                return true;
            }
        }
        false
    }

    pub fn auto_select_best_output(&self, preferred_name: Option<&str>) -> Option<String> {
        let outputs = self.list_outputs();
        if outputs.is_empty() {
            return None;
        }
        if let Some(pref) = preferred_name {
            if outputs.iter().any(|o| o.name == pref) && self.select_output_by_name(pref) {
                return Some(pref.to_string());
            }
        }
        let best = outputs
            .iter()
            .find(|o| o.is_loop_midi)
            .or_else(|| outputs.first())?;
        if self.select_output_by_name(&best.name) {
            Some(best.name.clone())
        } else {
            None
        }
    }

    pub fn selected_port_name(&self) -> Option<String> {
        self.inner.lock().unwrap().selected_port_name.clone()
    }

    pub fn is_connected(&self) -> bool {
        self.inner.lock().unwrap().conn.is_some()
    }

    pub fn midi_map(&self) -> MidiMap {
        self.inner.lock().unwrap().midi_map.clone()
    }

    pub fn set_midi_map(&self, map: MidiMap) {
        self.inner.lock().unwrap().midi_map = map;
    }

    pub fn set_page_count(&self, count: usize) {
        let mut st = self.inner.lock().unwrap();
        st.max_page = count.saturating_sub(1).max(3);
        if st.current_page > st.max_page {
            st.current_page = st.max_page;
        }
    }

    pub fn set_tracked_page(&self, page: usize) {
        let mut st = self.inner.lock().unwrap();
        st.current_page = page.min(st.max_page);
    }

    pub fn logs(&self) -> Vec<MidiLogEntry> {
        self.inner.lock().unwrap().logs.iter().cloned().collect()
    }

    pub fn clear_logs(&self) {
        self.inner.lock().unwrap().logs.clear();
    }

    fn push_log(st: &mut MidiState, kind: &str, detail: String, label: &str, sent: bool) {
        if st.logs.len() >= MAX_LOG_ENTRIES {
            st.logs.pop_front();
        }
        st.logs.push_back(MidiLogEntry {
            timestamp: Local::now().format("%H:%M:%S%.3f").to_string(),
            kind: kind.to_string(),
            detail,
            label: label.to_string(),
            sent,
        });
    }

    pub fn send_note_on(&self, note: u8, velocity: u8, label: &str) {
        let mut st = self.inner.lock().unwrap();
        let ch = st.midi_map.channel & 0x0f;
        let n = note.min(127);
        let v = velocity.clamp(1, 127);
        let sent = if let Some(ref mut conn) = st.conn {
            conn.send(&[0x90 | ch, n, v]).is_ok()
        } else {
            false
        };
        Self::push_log(&mut st, "NOTE ON", format!("N{} v{}", n, v), label, sent);
    }

    pub fn send_note_off(&self, note: u8, label: &str) {
        let mut st = self.inner.lock().unwrap();
        let ch = st.midi_map.channel & 0x0f;
        let n = note.min(127);
        let sent = if let Some(ref mut conn) = st.conn {
            conn.send(&[0x80 | ch, n, 0]).is_ok()
        } else {
            false
        };
        Self::push_log(&mut st, "NOTE OFF", format!("N{}", n), label, sent);
    }

    pub fn send_note_pulse(&self, note: u8, label: &str, duration_ms: u64) {
        self.send_note_on(note, 127, label);
        let engine = self.clone();
        let lbl = label.to_string();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(duration_ms));
            engine.send_note_off(note, &lbl);
        });
    }

    pub fn send_cc(&self, cc: u8, value: u8, label: &str) {
        let mut st = self.inner.lock().unwrap();
        let ch = st.midi_map.channel & 0x0f;
        let c = cc.min(127);
        let v = value.min(127);
        let sent = if let Some(ref mut conn) = st.conn {
            conn.send(&[0xb0 | ch, c, v]).is_ok()
        } else {
            false
        };
        Self::push_log(&mut st, "CC", format!("CC{} = {}", c, v), label, sent);
    }

    fn ensure_page(&self, target_page: usize) -> u64 {
        let (steps, step_note, label) = {
            let mut st = self.inner.lock().unwrap();
            let target = target_page.min(st.max_page);
            if target == st.current_page {
                return 0;
            }
            let forward = target > st.current_page;
            let steps = target.abs_diff(st.current_page);
            let note = if forward {
                st.midi_map.page_next
            } else {
                st.midi_map.page_prev
            };
            st.current_page = target;
            (steps, note, if forward { "PAGE NEXT" } else { "PAGE PREV" })
        };

        for i in 0..steps {
            let delay = (i as u64) * 30;
            let engine = self.clone();
            thread::spawn(move || {
                if delay > 0 {
                    thread::sleep(Duration::from_millis(delay));
                }
                engine.send_note_pulse(step_note, label, 20);
            });
        }
        (steps as u64) * 30
    }

    fn ensure_fade(&self, target_fade: usize) -> u64 {
        let note = {
            let mut st = self.inner.lock().unwrap();
            let target = target_fade.min(3);
            if target == st.active_fade_index {
                return 0;
            }
            st.active_fade_index = target;
            st.midi_map.fades.get(target).copied().unwrap_or(75)
        };
        let label = format!(
            "AUTO FADE: {}",
            FADE_PRESETS.get(target_fade).map(|p| p.1).unwrap_or("CUE")
        );
        self.send_note_pulse(note, &label, 25);
        25
    }

    pub fn send_bpm_tap_burst(&self, bpm: f64, tap_count: u8, label: &str) {
        let safe_bpm = (bpm.clamp(40.0, 300.0) * 10.0).round() / 10.0;
        let count = tap_count.clamp(3, 8);
        let interval_ms = (60000.0 / safe_bpm).round() as u64;
        let (tap_note, bpm_gen) = {
            let mut st = self.inner.lock().unwrap();
            st.bpm_generation += 1;
            (st.midi_map.tap, st.bpm_generation)
        };
        let engine = self.clone();
        let base_label = label.to_string();
        thread::spawn(move || {
            for i in 0..count {
                if i > 0 {
                    thread::sleep(Duration::from_millis(interval_ms));
                }
                if engine.inner.lock().unwrap().bpm_generation != bpm_gen {
                    break;
                }
                engine.send_note_pulse(
                    tap_note,
                    &format!("{} (tap {}/{})", base_label, i + 1, count),
                    25,
                );
            }
        });
    }

    pub fn trigger_event(&self, evt: &ShowEvent, send_go_after_tile: bool) {
        let map = self.midi_map();
        match evt.kind.as_str() {
            "cue" => {
                let page_delay = self.ensure_page(evt.page.unwrap_or(0));
                let fade_delay = evt.fade_override.map(|f| self.ensure_fade(f)).unwrap_or(0);
                let total_delay = page_delay.max(fade_delay);
                let slot = evt.slot.unwrap_or(0).min(31);
                let note = map.tiles.get(slot).copied().unwrap_or(slot as u8);
                let go_note = map.go;
                let lbl = format!("CUE: {}", evt.label);
                let engine = self.clone();
                thread::spawn(move || {
                    if total_delay > 0 {
                        thread::sleep(Duration::from_millis(total_delay));
                    }
                    engine.send_note_pulse(note, &lbl, 45);
                    if send_go_after_tile {
                        thread::sleep(Duration::from_millis(35));
                        engine.send_note_pulse(go_note, "GO", 45);
                    }
                });
            }
            "hit" => {
                let page_delay = self.ensure_page(evt.page.unwrap_or(0));
                let hit_idx = evt.hit_index.unwrap_or(0).min(7);
                let note = map.hits.get(hit_idx).copied().unwrap_or(32 + hit_idx as u8);
                let hold_ms = ((evt.duration.max(0.08)) * 1000.0).round() as u64;
                let on_lbl = format!("HIT ON: {}", evt.label);
                let off_lbl = format!("HIT OFF: {}", evt.label);
                let engine = self.clone();
                thread::spawn(move || {
                    if page_delay > 0 {
                        thread::sleep(Duration::from_millis(page_delay));
                    }
                    engine.inner.lock().unwrap().active_holds.insert(note);
                    engine.send_note_on(note, 127, &on_lbl);
                    thread::sleep(Duration::from_millis(hold_ms));
                    engine.inner.lock().unwrap().active_holds.remove(&note);
                    engine.send_note_off(note, &off_lbl);
                });
            }
            "accent" => {
                let idx = evt.accent_index.unwrap_or(0).min(2);
                let note = map.accents.get(idx).copied().unwrap_or(48 + idx as u8);
                if idx == 2 {
                    let hold_ms = ((evt.duration.max(0.08)) * 1000.0).round() as u64;
                    let engine = self.clone();
                    thread::spawn(move || {
                        engine.inner.lock().unwrap().active_holds.insert(note);
                        engine.send_note_on(note, 127, "STROBE ON");
                        thread::sleep(Duration::from_millis(hold_ms));
                        engine.inner.lock().unwrap().active_holds.remove(&note);
                        engine.send_note_off(note, "STROBE OFF");
                    });
                } else {
                    self.send_note_pulse(note, if idx == 0 { "WHITE" } else { "BLACKOUT" }, 45);
                }
            }
            "color" => {
                let idx = evt.color_index.unwrap_or(11).min(11);
                let note = map.colors.get(idx).copied().unwrap_or(60 + idx as u8);
                let name = COLOR_CHIPS.get(idx).map(|c| c.name).unwrap_or("Color");
                self.send_note_pulse(note, &format!("COLOR: {}", name), 45);
            }
            "fade" => {
                let idx = evt.fade_index.unwrap_or(3).min(3);
                self.inner.lock().unwrap().active_fade_index = idx;
                let note = map.fades.get(idx).copied().unwrap_or(72 + idx as u8);
                let name = FADE_PRESETS.get(idx).map(|f| f.1).unwrap_or("CUE");
                self.send_note_pulse(note, &format!("FADE: {}", name), 45);
            }
            "speed" => {
                let idx = evt.speed_index.unwrap_or(1).min(2);
                let note = map.speeds.get(idx).copied().unwrap_or(76 + idx as u8);
                let name = SPEED_PRESETS.get(idx).copied().unwrap_or("1.0x");
                self.send_note_pulse(note, &format!("SPEED: {}", name), 45);
            }
            "bpm" => {
                self.send_bpm_tap_burst(
                    evt.bpm.unwrap_or(128.0),
                    evt.taps.unwrap_or(4),
                    &evt.label,
                );
            }
            "mute" => {
                let idx = evt.mute_index.unwrap_or(0).min(3);
                let note = map.mutes.get(idx).copied().unwrap_or(52 + idx as u8);
                self.send_note_pulse(note, &format!("MUTE GRP {}", idx + 1), 45);
            }
            "master" => {
                let pct = evt.master_value.unwrap_or(100).min(100);
                let val = ((pct as f32 / 100.0) * 127.0).round() as u8;
                self.send_cc(map.master_cc, val, &format!("MASTER {}%", pct));
            }
            "release" => {
                self.inner.lock().unwrap().active_fade_index = 3;
                self.send_note_pulse(map.release_all, "RELEASE ALL", 45);
            }
            _ => {}
        }
    }

    pub fn release_all_holds(&self) {
        let holds: Vec<u8> = {
            let mut st = self.inner.lock().unwrap();
            st.bpm_generation += 1;
            st.active_holds.drain().collect()
        };
        for note in holds {
            self.send_note_off(note, "STOP HOLD");
        }
    }
}

pub fn format_midi_note(note: u8, channel: u8) -> String {
    const NAMES: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    let oct = (note as i32 / 12) - 1;
    let ch = if channel == 0 {
        String::new()
    } else {
        format!(" CH{}", channel + 1)
    };
    format!("N{} ({}{}){}", note, NAMES[(note % 12) as usize], oct, ch)
}
