use crate::models::{
    now_millis, KohadaCue, KohadaHit, KohadaShow, LiveStageState, PreflightIssue, Show, ShowEvent,
    ShowMarker, SongSection, TransitionInfo, ValidationReport,
};
use crate::theme::{
    get_section_type_meta, ACCENTS, COLOR_CHIPS, FADE_PRESETS, GROUP_MUTES, ROW_META, SPEED_PRESETS,
};
use anyhow::{anyhow, Result};
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;

pub fn get_event_priority(ev: &ShowEvent) -> u32 {
    match ev.kind.as_str() {
        "release" => 0,
        "bpm" => 1,
        "fade" => 2,
        "speed" => 3,
        "color" => 4,
        "master" => 5,
        "mute" => 6,
        "cue" => 10,
        "hit" => 11,
        "accent" => 12,
        _ => 20,
    }
}

pub fn sort_show_events(events: &[ShowEvent]) -> Vec<ShowEvent> {
    let mut out = events.to_vec();
    out.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| get_event_priority(a).cmp(&get_event_priority(b)))
    });
    out
}

pub fn migrate_fade_events_to_cues(events: &[ShowEvent]) -> Vec<ShowEvent> {
    if !events.iter().any(|e| e.kind == "fade") {
        return events.to_vec();
    }
    let sorted = sort_show_events(events);
    let mut active_fade_idx: usize = 3;
    let mut result = Vec::with_capacity(sorted.len());

    for mut ev in sorted {
        match ev.kind.as_str() {
            "fade" => {
                active_fade_idx = ev.fade_index.unwrap_or(3).min(3);
            }
            "release" => {
                active_fade_idx = 3;
                result.push(ev);
            }
            "cue" => {
                if ev.fade_override.is_none() && active_fade_idx != 3 {
                    ev.fade_override = Some(active_fade_idx);
                }
                result.push(ev);
            }
            _ => result.push(ev),
        }
    }
    result
}

pub fn compute_cue_transitions(
    events: &[ShowEvent],
    bpm: f64,
    kohada_show: &KohadaShow,
) -> HashMap<String, TransitionInfo> {
    let mut active_bpm = bpm.clamp(40.0, 300.0);
    let sorted = sort_show_events(events);
    let mut active_fade_idx: usize = 3;
    let mut result = HashMap::new();

    for ev in sorted {
        match ev.kind.as_str() {
            "fade" => active_fade_idx = ev.fade_index.unwrap_or(3).min(3),
            "bpm" => {
                if let Some(b) = ev.bpm {
                    if (40.0..=300.0).contains(&b) {
                        active_bpm = b;
                    }
                }
            }
            "release" => active_fade_idx = 3,
            "cue" => {
                let cue_meta = kohada_show.find_cue(ev.page.unwrap_or(0), ev.slot.unwrap_or(0));
                let base_fade = ev
                    .fade_beats
                    .or_else(|| cue_meta.map(|c| c.fade_beats))
                    .unwrap_or(4.0);
                let delay_spread = ev
                    .delay_spread
                    .or_else(|| cue_meta.map(|c| c.delay_spread))
                    .unwrap_or(0.0);
                let effective_fade_idx = ev.fade_override.unwrap_or(active_fade_idx).min(3);
                let (override_beats, override_label) = match effective_fade_idx {
                    0 => (Some(0.0), Some("SNAP")),
                    1 => (Some(0.5), Some("FAST")),
                    2 => (Some(8.0), Some("SLOW")),
                    _ => (None, None),
                };
                let eff_fade = override_beats.unwrap_or(base_fade);
                let eff_spread = if override_beats == Some(0.0) { 0.0 } else { delay_spread };
                let total_beats = (eff_fade + eff_spread).max(0.0);
                let transition_sec = if total_beats > 0.0 {
                    (total_beats / active_bpm) * 60.0
                } else {
                    0.0
                };
                let seq_beats = cue_meta.map(|c| c.sequence_total_beats).unwrap_or(0.0);
                let seq_sec = if seq_beats > 0.0 {
                    (seq_beats / active_bpm) * 60.0
                } else {
                    0.0
                };

                result.insert(
                    ev.id.clone(),
                    TransitionInfo {
                        start_time: ev.time,
                        end_time: ev.time + transition_sec,
                        transition_sec: (transition_sec * 100.0).round() / 100.0,
                        fade_beats: eff_fade,
                        delay_spread: eff_spread,
                        total_beats: (total_beats * 100.0).round() / 100.0,
                        override_label,
                        fade_override: ev.fade_override,
                        effective_fade_idx,
                        play_mode: cue_meta
                            .map(|c| c.play_mode.clone())
                            .unwrap_or_else(|| "hold".to_string()),
                        sequence_sec: (seq_sec * 100.0).round() / 100.0,
                        behavior_summary: cue_meta
                            .map(|c| c.behavior_summary.clone())
                            .unwrap_or_else(|| "Static hold look".to_string()),
                    },
                );
            }
            _ => {}
        }
    }
    result
}

pub fn compute_live_stage_state(
    events: &[ShowEvent],
    current_time: f64,
    kohada_show: &KohadaShow,
) -> LiveStageState {
    let mut state = LiveStageState {
        master_pct: 100,
        fade_label: "CUE DEFAULT".to_string(),
        speed_label: "1.0x".to_string(),
        ..Default::default()
    };

    let sorted = sort_show_events(events);
    for ev in sorted {
        if ev.time > current_time + 0.02 {
            break;
        }
        match ev.kind.as_str() {
            "release" => {
                state.color_tint = None;
                state.color_name = None;
                state.blackout = false;
                state.white_house = false;
                state.fade_label = "CUE DEFAULT".to_string();
                state.speed_label = "1.0x".to_string();
            }
            "cue" => {
                state.active_cue_label = Some(ev.label.clone());
                state.active_cue_category = ev.category.clone();
                if let Some(c) = kohada_show.find_cue(ev.page.unwrap_or(0), ev.slot.unwrap_or(0)) {
                    state.active_sprite = c.sprite.clone();
                }
                if let Some(fo) = ev.fade_override {
                    if let Some(fp) = FADE_PRESETS.get(fo) {
                        state.fade_label = fp.1.to_string();
                    }
                }
            }
            "hit" => {
                if current_time <= ev.time + ev.duration.max(0.25) {
                    state.active_hit_label = Some(ev.label.clone());
                    if let Some(h) = kohada_show.find_hit(ev.page.unwrap_or(0), ev.hit_index.unwrap_or(0)) {
                        if h.sprite.is_some() {
                            state.active_sprite = h.sprite.clone();
                        }
                    }
                }
            }
            "accent" => {
                match ev.accent_index.unwrap_or(0) {
                    0 => state.white_house = !state.white_house,
                    1 => state.blackout = !state.blackout,
                    2 => {
                        if current_time <= ev.time + ev.duration.max(0.2) {
                            state.strobe = true;
                        }
                    }
                    _ => {}
                }
            }
            "color" => {
                let idx = ev.color_index.unwrap_or(11);
                if idx == 11 {
                    state.color_tint = None;
                    state.color_name = None;
                } else if let Some(chip) = COLOR_CHIPS.get(idx) {
                    state.color_tint = Some(chip.hex);
                    state.color_name = Some(chip.name.to_string());
                }
            }
            "fade" => {
                if let Some(fp) = FADE_PRESETS.get(ev.fade_index.unwrap_or(3)) {
                    state.fade_label = fp.1.to_string();
                }
            }
            "speed" => {
                if let Some(sp) = SPEED_PRESETS.get(ev.speed_index.unwrap_or(1)) {
                    state.speed_label = sp.to_string();
                }
            }
            "master" => {
                state.master_pct = ev.master_value.unwrap_or(100).min(100);
            }
            _ => {}
        }
    }
    state
}

// ---- External Section Importer ----

pub fn parse_timestamp(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(v) = s.parse::<f64>() {
        return Some(v.max(0.0));
    }
    let parts: Vec<f64> = s.split(':').filter_map(|p| p.trim().parse::<f64>().ok()).collect();
    match parts.len() {
        2 => Some((parts[0] * 60.0 + parts[1]).max(0.0)),
        3 => Some((parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]).max(0.0)),
        _ => None,
    }
}

pub fn parse_external_sections(raw_text: &str, total_duration: f64) -> Result<(Option<f64>, Vec<SongSection>)> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("Section input is empty."));
    }

    let mut detected_bpm: Option<f64> = None;
    struct RawSec {
        name: String,
        start: f64,
        end: Option<f64>,
        color: Option<String>,
        role: Option<String>,
    }
    let mut items: Vec<RawSec> = Vec::new();

    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: Value = serde_json::from_str(trimmed)?;
        if let Some(b) = val.get("bpm").and_then(|v| v.as_f64()) {
            detected_bpm = Some(b);
        }
        let arr = val
            .as_array()
            .or_else(|| val.get("sections").and_then(|v| v.as_array()))
            .or_else(|| val.get("markers").and_then(|v| v.as_array()))
            .ok_or_else(|| anyhow!("JSON must contain a non-empty \"sections\" array."))?;

        for s in arr {
            let start = s
                .get("start")
                .or_else(|| s.get("time"))
                .or_else(|| s.get("startTime"))
                .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(parse_timestamp)));
            let Some(start) = start else { continue };
            let end = s
                .get("end")
                .or_else(|| s.get("endTime"))
                .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(parse_timestamp)));
            let name = s
                .get("name")
                .or_else(|| s.get("label"))
                .and_then(|v| v.as_str())
                .unwrap_or("Section")
                .trim()
                .to_string();
            items.push(RawSec {
                name,
                start,
                end,
                color: s.get("color").and_then(|v| v.as_str()).map(|x| x.to_string()),
                role: s.get("role").and_then(|v| v.as_str()).map(|x| x.to_string()),
            });
        }
    } else {
        let bpm_re = Regex::new(r"(?i)^bpm\s*[:=]\s*(\d+(?:\.\d+)?)")?;
        let range_re = Regex::new(
            r"(?i)^[-*•]?\s*(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?)\s*[:|\-–—]?\s*(.+)$",
        )?;
        let single_re = Regex::new(r"^[-*•]?\s*(\d+:\d{2}(?:\.\d+)?)\s*[:|\-–—]?\s*(.+)$")?;

        for line in trimmed.lines().map(|l| l.trim()) {
            if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
                continue;
            }
            if let Some(c) = bpm_re.captures(line) {
                if let Ok(b) = c[1].parse::<f64>() {
                    detected_bpm = Some(b.round());
                }
                continue;
            }
            if line.contains('\t') {
                let cols: Vec<&str> = line.split('\t').map(|c| c.trim()).collect();
                if let Some(t0) = cols.first().and_then(|s| parse_timestamp(s)) {
                    let t1 = cols.get(1).and_then(|s| parse_timestamp(s));
                    let name = if t1.is_some() && cols.len() >= 3 {
                        cols[2..].join(" ")
                    } else {
                        cols[1..].join(" ")
                    };
                    items.push(RawSec {
                        name: if name.is_empty() { "Section".into() } else { name },
                        start: t0,
                        end: t1,
                        color: None,
                        role: None,
                    });
                    continue;
                }
            }
            if let Some(c) = range_re.captures(line) {
                if let Some(s) = parse_timestamp(&c[1]) {
                    items.push(RawSec {
                        name: c[3].trim().to_string(),
                        start: s,
                        end: parse_timestamp(&c[2]),
                        color: None,
                        role: None,
                    });
                    continue;
                }
            }
            if let Some(c) = single_re.captures(line) {
                if let Some(s) = parse_timestamp(&c[1]) {
                    items.push(RawSec {
                        name: c[2].trim().to_string(),
                        start: s,
                        end: None,
                        color: None,
                        role: None,
                    });
                    continue;
                }
            }
            if line.contains(',') {
                let cols: Vec<&str> = line
                    .split(',')
                    .map(|c| c.trim().trim_matches('"'))
                    .collect();
                let c0 = cols.first().and_then(|s| parse_timestamp(s));
                let c1 = cols.get(1).and_then(|s| parse_timestamp(s));
                let c2 = cols.get(2).and_then(|s| parse_timestamp(s));
                if let (Some(s), Some(e)) = (c0, c1) {
                    items.push(RawSec {
                        name: cols.get(2).copied().unwrap_or("Section").to_string(),
                        start: s,
                        end: Some(e),
                        color: None,
                        role: None,
                    });
                } else if let Some(s) = c1 {
                    items.push(RawSec {
                        name: cols.first().copied().unwrap_or("Section").to_string(),
                        start: s,
                        end: c2,
                        color: None,
                        role: None,
                    });
                }
            }
        }
    }

    if items.is_empty() {
        return Err(anyhow!(
            "No valid sections found. Use JSON, Audacity .txt, CSV, or lines like \"0:18 - 0:28 Drop\"."
        ));
    }

    items.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    let last_end = items
        .last()
        .map(|i| i.end.unwrap_or(i.start + 8.0))
        .unwrap_or(8.0);
    let max_end = total_duration.max(last_end);
    let ts = now_millis();

    let sections = items
        .iter()
        .enumerate()
        .map(|(idx, it)| {
            let next_start = items.get(idx + 1).map(|n| n.start).unwrap_or(max_end);
            let end = it
                .end
                .filter(|&e| e > it.start)
                .map(|e| e.min(max_end))
                .unwrap_or_else(|| next_start.max(it.start + 0.5));
            let meta = get_section_type_meta(it.role.as_deref().unwrap_or(&it.name));
            SongSection {
                id: format!("sec_ext_{}_{}", idx, ts),
                name: it.name.clone(),
                role: Some(it.role.clone().unwrap_or_else(|| meta.id.to_string())),
                start: (it.start * 100.0).round() / 100.0,
                end: (end * 100.0).round() / 100.0,
                color: it.color.clone().unwrap_or_else(|| meta.color.to_string()),
                energy: Some(meta.energy),
                feel: Some(meta.feel.to_string()),
                transition: Some(meta.transition.to_string()),
                master_pct: Some(meta.master_pct),
                color_index: None,
                notes: Some(String::new()),
            }
        })
        .collect();

    Ok((detected_bpm, sections))
}

// ---- Show Plan Importer (.kplan.json / .kshow.json) ----

fn norm_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub struct ParsedPlan {
    pub title: Option<String>,
    pub audio_path: Option<String>,
    pub audio_name: Option<String>,
    pub bpm: Option<f64>,
    pub duration: Option<f64>,
    pub sections: Vec<SongSection>,
    pub events: Vec<ShowEvent>,
    pub markers: Vec<ShowMarker>,
}

pub fn parse_show_plan(raw_json: &str, kohada_show: &KohadaShow) -> Result<ParsedPlan> {
    let val: Value = serde_json::from_str(raw_json)?;
    let title = val.get("title").and_then(|v| v.as_str()).map(|s| s.to_string());
    let audio_path = val.get("audioPath").and_then(|v| v.as_str()).map(|s| s.to_string());
    let audio_name = val.get("audioName").and_then(|v| v.as_str()).map(|s| s.to_string());
    let bpm = val.get("bpm").and_then(|v| v.as_f64());
    let duration = val.get("duration").and_then(|v| v.as_f64());

    let sections = if val.get("sections").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) {
        parse_external_sections(raw_json, duration.unwrap_or(0.0))
            .map(|(_, s)| s)
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let markers = val
        .get("markers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let t = m.get("time").and_then(|v| v.as_f64())?;
                    let label = m.get("label").and_then(|v| v.as_str()).unwrap_or("Marker").to_string();
                    Some(ShowMarker { id: None, time: t, label })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut cues_by_name: HashMap<String, &KohadaCue> = HashMap::new();
    let mut hits_by_name: HashMap<String, &KohadaHit> = HashMap::new();
    for p in &kohada_show.pages {
        for c in &p.cues {
            if !c.empty {
                cues_by_name.entry(norm_key(&c.name)).or_insert(c);
                if !c.cue_id.is_empty() {
                    cues_by_name.entry(norm_key(&c.cue_id)).or_insert(c);
                }
            }
        }
        for h in &p.hits {
            if !h.empty {
                hits_by_name.entry(norm_key(&h.name)).or_insert(h);
                if !h.cue_id.is_empty() {
                    hits_by_name.entry(norm_key(&h.cue_id)).or_insert(h);
                }
            }
        }
    }

    let ts = now_millis();
    let mut raw_events = Vec::new();
    if let Some(arr) = val.get("events").and_then(|v| v.as_array()) {
        for (idx, item) in arr.iter().enumerate() {
            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let time = item.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0);
            let dur = item.get("duration").and_then(|v| v.as_f64()).unwrap_or(1.5).max(0.1);
            let id = format!("evt_imp_{}_{}", ts, idx);

            match kind.as_str() {
                "cue" => {
                    let cname = item
                        .get("cueName")
                        .or_else(|| item.get("label"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let matched = cues_by_name.get(&norm_key(cname)).copied();
                    let page = matched
                        .map(|c| c.page)
                        .or_else(|| item.get("page").and_then(|v| v.as_u64()).map(|x| x as usize))
                        .unwrap_or(0);
                    let slot = matched
                        .map(|c| c.slot)
                        .or_else(|| item.get("slot").and_then(|v| v.as_u64()).map(|x| x as usize))
                        .unwrap_or(0)
                        .min(31);
                    let row = slot / 8;
                    let rm = ROW_META.get(row).unwrap_or(&ROW_META[0]);
                    let label = matched
                        .map(|c| c.name.clone())
                        .unwrap_or_else(|| if !cname.is_empty() { cname.to_string() } else { format!("Cue #{}", slot + 1) });
                    raw_events.push(ShowEvent {
                        id,
                        kind: "cue".into(),
                        lane: "cues".into(),
                        label,
                        color: format!("#{:06x}", rm.hex),
                        time,
                        duration: dur,
                        page: Some(page),
                        slot: Some(slot),
                        category: Some(rm.name.into()),
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: None,
                        fade_override: item.get("fadeOverride").and_then(|v| v.as_u64()).map(|x| x as usize),
                        speed_index: None,
                        mute_index: None,
                        master_value: None,
                        bpm: None,
                        taps: None,
                        fade_beats: matched.map(|c| c.fade_beats),
                        delay_spread: matched.map(|c| c.delay_spread),
                    });
                }
                "hit" => {
                    let hname = item
                        .get("hitName")
                        .or_else(|| item.get("label"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let matched = hits_by_name.get(&norm_key(hname)).copied();
                    let page = matched
                        .map(|h| h.page)
                        .or_else(|| item.get("page").and_then(|v| v.as_u64()).map(|x| x as usize))
                        .unwrap_or(0);
                    let hi = matched
                        .map(|h| h.index)
                        .or_else(|| item.get("hitIndex").and_then(|v| v.as_u64()).map(|x| x as usize))
                        .unwrap_or(0)
                        .min(7);
                    let label = matched
                        .map(|h| h.name.clone())
                        .unwrap_or_else(|| if !hname.is_empty() { hname.to_string() } else { format!("HIT {}", hi + 1) });
                    raw_events.push(ShowEvent {
                        id,
                        kind: "hit".into(),
                        lane: "hits".into(),
                        label,
                        color: "#06b6d4".into(),
                        time,
                        duration: dur,
                        page: Some(page),
                        slot: None,
                        category: None,
                        hit_index: Some(hi),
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
                    });
                }
                "accent" => {
                    let ai = item
                        .get("accentIndex")
                        .and_then(|v| v.as_u64())
                        .map(|x| x as usize)
                        .unwrap_or_else(|| {
                            let s = item.get("accent").or_else(|| item.get("label")).and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                            if s.contains("white") { 0 } else if s.contains("black") { 1 } else { 2 }
                        })
                        .min(2);
                    let acc = &ACCENTS[ai];
                    raw_events.push(ShowEvent {
                        id,
                        kind: "accent".into(),
                        lane: "hits".into(),
                        label: acc.name.into(),
                        color: format!("#{:06x}", acc.hex),
                        time,
                        duration: dur,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: Some(ai),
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
                    });
                }
                "color" => {
                    let ci = item
                        .get("colorIndex")
                        .and_then(|v| v.as_u64())
                        .map(|x| x as usize)
                        .unwrap_or_else(|| {
                            let cn = norm_key(item.get("colorName").or_else(|| item.get("label")).and_then(|v| v.as_str()).unwrap_or(""));
                            COLOR_CHIPS.iter().find(|c| norm_key(c.name) == cn).map(|c| c.index).unwrap_or(11)
                        })
                        .min(11);
                    let chip = &COLOR_CHIPS[ci];
                    raw_events.push(ShowEvent {
                        id,
                        kind: "color".into(),
                        lane: "colors".into(),
                        label: chip.name.into(),
                        color: format!("#{:06x}", chip.hex),
                        time,
                        duration: dur,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: Some(ci),
                        fade_index: None,
                        fade_override: None,
                        speed_index: None,
                        mute_index: None,
                        master_value: None,
                        bpm: None,
                        taps: None,
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "fade" => {
                    let fi = item
                        .get("fadeIndex")
                        .and_then(|v| v.as_u64())
                        .map(|x| x as usize)
                        .unwrap_or_else(|| {
                            let s = item.get("fade").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                            if s.contains("snap") { 0 } else if s.contains("fast") { 1 } else if s.contains("slow") { 2 } else { 3 }
                        })
                        .min(3);
                    raw_events.push(ShowEvent {
                        id,
                        kind: "fade".into(),
                        lane: "fx".into(),
                        label: format!("Fade: {}", FADE_PRESETS[fi].1),
                        color: "#8b5cf6".into(),
                        time,
                        duration: 0.7,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: Some(fi),
                        fade_override: None,
                        speed_index: None,
                        mute_index: None,
                        master_value: None,
                        bpm: None,
                        taps: None,
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "speed" => {
                    let si = item
                        .get("speedIndex")
                        .and_then(|v| v.as_u64())
                        .map(|x| x as usize)
                        .unwrap_or_else(|| {
                            let s = item.get("speed").and_then(|v| v.as_str()).unwrap_or("");
                            if s.contains("0.5") { 0 } else if s.contains("2") { 2 } else { 1 }
                        })
                        .min(2);
                    raw_events.push(ShowEvent {
                        id,
                        kind: "speed".into(),
                        lane: "fx".into(),
                        label: format!("Speed {}", SPEED_PRESETS[si]),
                        color: "#6366f1".into(),
                        time,
                        duration: 0.9,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: None,
                        fade_override: None,
                        speed_index: Some(si),
                        mute_index: None,
                        master_value: None,
                        bpm: None,
                        taps: None,
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "master" => {
                    let pct = item.get("masterValue").and_then(|v| v.as_u64()).unwrap_or(100).min(100) as u8;
                    raw_events.push(ShowEvent {
                        id,
                        kind: "master".into(),
                        lane: "fx".into(),
                        label: format!("Master {}%", pct),
                        color: "#10b981".into(),
                        time,
                        duration: 0.9,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: None,
                        fade_override: None,
                        speed_index: None,
                        mute_index: None,
                        master_value: Some(pct),
                        bpm: None,
                        taps: None,
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "mute" => {
                    let mi = item.get("muteIndex").and_then(|v| v.as_u64()).unwrap_or(0).min(3) as usize;
                    raw_events.push(ShowEvent {
                        id,
                        kind: "mute".into(),
                        lane: "fx".into(),
                        label: GROUP_MUTES[mi].into(),
                        color: "#f59e0b".into(),
                        time,
                        duration: 0.6,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: None,
                        fade_override: None,
                        speed_index: None,
                        mute_index: Some(mi),
                        master_value: None,
                        bpm: None,
                        taps: None,
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "release" => {
                    raw_events.push(ShowEvent {
                        id,
                        kind: "release".into(),
                        lane: "fx".into(),
                        label: "RELEASE ALL".into(),
                        color: "#ef4444".into(),
                        time,
                        duration: 0.7,
                        page: None,
                        slot: None,
                        category: None,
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
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                "bpm" => {
                    let b = item.get("bpm").and_then(|v| v.as_f64()).unwrap_or(128.0);
                    raw_events.push(ShowEvent {
                        id,
                        kind: "bpm".into(),
                        lane: "fx".into(),
                        label: format!("BPM {:.0}", b),
                        color: "#14b8a6".into(),
                        time,
                        duration: 1.0,
                        page: None,
                        slot: None,
                        category: None,
                        hit_index: None,
                        accent_index: None,
                        color_index: None,
                        fade_index: None,
                        fade_override: None,
                        speed_index: None,
                        mute_index: None,
                        master_value: None,
                        bpm: Some(b),
                        taps: Some(4),
                        fade_beats: None,
                        delay_spread: None,
                    });
                }
                _ => {}
            }
        }
    }

    let events = migrate_fade_events_to_cues(&raw_events);
    Ok(ParsedPlan {
        title,
        audio_path,
        audio_name,
        bpm,
        duration,
        sections,
        events,
        markers,
    })
}

// ---- Preflight Validator & Auto-Fix ----

pub fn validate_show(show: &Show, kohada_show: &KohadaShow) -> ValidationReport {
    let mut issues = Vec::new();
    let events = sort_show_events(&show.events);
    if events.is_empty() {
        return ValidationReport { ok: true, ..Default::default() };
    }

    let mut white_on: Option<&ShowEvent> = None;
    let mut blackout_on: Option<&ShowEvent> = None;
    let mut mute_on: [Option<&ShowEvent>; 4] = [None, None, None, None];

    for ev in &events {
        match ev.kind.as_str() {
            "release" => {
                white_on = None;
                blackout_on = None;
                mute_on = [None, None, None, None];
            }
            "accent" => match ev.accent_index {
                Some(0) => white_on = if white_on.is_some() { None } else { Some(ev) },
                Some(1) => blackout_on = if blackout_on.is_some() { None } else { Some(ev) },
                _ => {}
            },
            "mute" => {
                let idx = ev.mute_index.unwrap_or(0);
                if idx < 4 {
                    mute_on[idx] = if mute_on[idx].is_some() { None } else { Some(ev) };
                }
            }
            _ => {}
        }
    }

    if let Some(ev) = blackout_on {
        issues.push(PreflightIssue {
            id: format!("unclosed_bo_{}", ev.id),
            severity: "error".into(),
            time: ev.time,
            title: "Unclosed BLACKOUT Toggle".into(),
            detail: format!("BLACKOUT turned ON at {:.2}s and is never toggled OFF or released.", ev.time),
            fixable: true,
            fix_kind: Some("close-toggle".into()),
            cue_id: None,
            accent_index: Some(1),
            mute_index: None,
        });
    }
    if let Some(ev) = white_on {
        issues.push(PreflightIssue {
            id: format!("unclosed_white_{}", ev.id),
            severity: "error".into(),
            time: ev.time,
            title: "Unclosed WHITE (House) Toggle".into(),
            detail: format!("WHITE turned ON at {:.2}s and is never turned OFF or released.", ev.time),
            fixable: true,
            fix_kind: Some("close-toggle".into()),
            cue_id: None,
            accent_index: Some(0),
            mute_index: None,
        });
    }
    for (idx, m_ev) in mute_on.iter().enumerate() {
        if let Some(ev) = m_ev {
            issues.push(PreflightIssue {
                id: format!("unclosed_mute_{}_{}", idx, ev.id),
                severity: "warning".into(),
                time: ev.time,
                title: format!("Unclosed Mute Grp {}", idx + 1),
                detail: format!("Group {} muted at {:.2}s and never unmuted or released.", idx + 1, ev.time),
                fixable: true,
                fix_kind: Some("close-toggle".into()),
                cue_id: None,
                accent_index: None,
                mute_index: Some(idx),
            });
        }
    }

    let transitions = compute_cue_transitions(&events, show.bpm, kohada_show);
    for sec in &show.sections {
        let meta = get_section_type_meta(sec.role.as_deref().unwrap_or(&sec.name));
        let is_heavy = matches!(sec.transition.as_deref(), Some("snap") | Some("blackout-snap"))
            || matches!(meta.id, "breakdown" | "mega-breakdown" | "chorus" | "hits");
        if !is_heavy {
            continue;
        }
        if let Some(entry_cue) = events
            .iter()
            .find(|ev| ev.kind == "cue" && (ev.time - sec.start).abs() <= 0.35)
        {
            if let Some(tr) = transitions.get(&entry_cue.id) {
                if tr.transition_sec > 0.6 {
                    issues.push(PreflightIssue {
                        id: format!("slow_fade_{}", entry_cue.id),
                        severity: "warning".into(),
                        time: entry_cue.time,
                        title: format!("Slow Fade on \"{}\" ({:.1}s)", sec.name, tr.transition_sec),
                        detail: format!(
                            "Cue \"{}\" takes {:.1}s to fade in on a high-impact section. Set Fade to SNAP (0 bt).",
                            entry_cue.label, tr.transition_sec
                        ),
                        fixable: true,
                        fix_kind: Some("insert-snap".into()),
                        cue_id: Some(entry_cue.id.clone()),
                        accent_index: None,
                        mute_index: None,
                    });
                }
            }
        }
    }

    let cues: Vec<&ShowEvent> = events.iter().filter(|e| e.kind == "cue").collect();
    for pair in cues.windows(2) {
        if pair[1].time - pair[0].time < 0.15 {
            issues.push(PreflightIssue {
                id: format!("collision_{}_{}", pair[0].id, pair[1].id),
                severity: "warning".into(),
                time: pair[1].time,
                title: format!(
                    "Cue Collision ({:.0}ms apart)",
                    (pair[1].time - pair[0].time) * 1000.0
                ),
                detail: format!(
                    "\"{}\" and \"{}\" fire almost simultaneously at {:.2}s.",
                    pair[0].label, pair[1].label, pair[1].time
                ),
                fixable: false,
                fix_kind: None,
                cue_id: None,
                accent_index: None,
                mute_index: None,
            });
        }
    }

    if show.duration > 0.0 {
        let oob: Vec<&ShowEvent> = events.iter().filter(|e| e.time > show.duration + 0.05).collect();
        if !oob.is_empty() {
            issues.push(PreflightIssue {
                id: "oob_events".into(),
                severity: "warning".into(),
                time: oob[0].time,
                title: format!("{} Event(s) Past Song End", oob.len()),
                detail: format!("Events scheduled after {:.1}s will never fire.", show.duration),
                fixable: true,
                fix_kind: Some("clamp-oob".into()),
                cue_id: None,
                accent_index: None,
                mute_index: None,
            });
        }
    }

    if events.len() >= 4 && !events.iter().any(|e| e.kind == "release" && e.time <= 0.25) {
        issues.push(PreflightIssue {
            id: "missing_start_release".into(),
            severity: "info".into(),
            time: 0.0,
            title: "No Clean-Slate RELEASE at 0:00".into(),
            detail: "Adding RELEASE ALL at 0:00 prevents stuck colors or mutes carrying over between songs.".into(),
            fixable: true,
            fix_kind: Some("add-start-release".into()),
            cue_id: None,
            accent_index: None,
            mute_index: None,
        });
    }

    let errors = issues.iter().filter(|i| i.severity == "error").count();
    let warnings = issues.iter().filter(|i| i.severity == "warning").count();
    let infos = issues.iter().filter(|i| i.severity == "info").count();
    ValidationReport {
        issues,
        errors,
        warnings,
        infos,
        ok: errors == 0 && warnings == 0,
    }
}

pub fn apply_preflight_fix(events: &[ShowEvent], duration: f64, issue: &PreflightIssue) -> Vec<ShowEvent> {
    let mut out = events.to_vec();
    let ts = now_millis();
    match issue.fix_kind.as_deref() {
        Some("close-toggle") => {
            let close_t = if duration > 0.0 {
                (issue.time + 0.5).min((duration - 0.15).max(0.1))
            } else {
                issue.time + 0.5
            };
            if let Some(ai) = issue.accent_index {
                out.push(ShowEvent {
                    id: format!("evt_fix_acc_{}", ts),
                    kind: "accent".into(),
                    lane: "hits".into(),
                    label: ACCENTS[ai].name.into(),
                    color: format!("#{:06x}", ACCENTS[ai].hex),
                    time: close_t,
                    duration: 0.4,
                    page: None,
                    slot: None,
                    category: None,
                    hit_index: None,
                    accent_index: Some(ai),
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
                });
            } else if let Some(mi) = issue.mute_index {
                out.push(ShowEvent {
                    id: format!("evt_fix_mute_{}", ts),
                    kind: "mute".into(),
                    lane: "fx".into(),
                    label: GROUP_MUTES[mi].into(),
                    color: "#f59e0b".into(),
                    time: close_t,
                    duration: 0.5,
                    page: None,
                    slot: None,
                    category: None,
                    hit_index: None,
                    accent_index: None,
                    color_index: None,
                    fade_index: None,
                    fade_override: None,
                    speed_index: None,
                    mute_index: Some(mi),
                    master_value: None,
                    bpm: None,
                    taps: None,
                    fade_beats: None,
                    delay_spread: None,
                });
            }
        }
        Some("insert-snap") => {
            if let Some(ref cid) = issue.cue_id {
                for ev in &mut out {
                    if &ev.id == cid {
                        ev.fade_override = Some(0);
                        break;
                    }
                }
            }
        }
        Some("clamp-oob") => {
            let max_t = (duration - 0.1).max(0.0);
            for ev in &mut out {
                if ev.time > duration {
                    ev.time = max_t;
                }
            }
        }
        Some("add-start-release") => {
            out.push(ShowEvent {
                id: format!("evt_fix_rel_{}", ts),
                kind: "release".into(),
                lane: "fx".into(),
                label: "RELEASE ALL".into(),
                color: "#ef4444".into(),
                time: 0.0,
                duration: 0.7,
                page: None,
                slot: None,
                category: None,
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
                fade_beats: None,
                delay_spread: None,
            });
        }
        _ => {}
    }
    sort_show_events(&out)
}

// ---- Metal Macros & Auto-Plan Generator ----

#[derive(Debug, Clone, Copy)]
pub struct MetalMacroDef {
    pub id: &'static str,
    pub name: &'static str,
    pub sub: &'static str,
    pub hex: u32,
    pub badge: &'static str,
}

pub const METAL_MACROS: &[MetalMacroDef] = &[
    MetalMacroDef { id: "breakdown-blackout-drop", name: "Breakdown Blackout Drop", sub: "BO pre-cut -> SNAP -> DROP + HIT", hex: 0xef4444, badge: "4 EVTS" },
    MetalMacroDef { id: "stomp-cascade-4", name: "Chug / Stomp Cascade (4x)", sub: "4 beat-synced HIT slams + strobe", hex: 0xf97316, badge: "5 EVTS" },
    MetalMacroDef { id: "riser-strobe-build", name: "Riser Strobe Build (2-Bar)", sub: "BUILD cue -> escalating STROBE", hex: 0xf59e0b, badge: "2 EVTS" },
    MetalMacroDef { id: "whiteout-blinder", name: "White-Out Blinder Flash", sub: "Paired WHITE flash (0.35s)", hex: 0xe2e8f0, badge: "2 EVTS" },
    MetalMacroDef { id: "halftime-stomp-shift", name: "Half-Time Red Breakdown", sub: "SNAP + 0.5x + Red + DROP + HIT", hex: 0xdc2626, badge: "4 EVTS" },
    MetalMacroDef { id: "chorus-lift", name: "Anthemic Chorus Lift", sub: "SNAP + 100% GM + Warm White + DROP", hex: 0xec4899, badge: "4 EVTS" },
    MetalMacroDef { id: "quiet-bridge", name: "Quiet Bridge Breather", sub: "SLOW + 0.5x + 65% GM + Cyan + AMBIENT", hex: 0x14b8a6, badge: "4 EVTS" },
    MetalMacroDef { id: "clean-outro", name: "Clean Outro Fade-Out", sub: "SLOW + AMBIENT -> GM 0% -> RELEASE", hex: 0x64748b, badge: "3 EVTS" },
];

fn pick_cue(ks: &KohadaShow, row: usize, offset: usize) -> (usize, usize, String, f64, f64) {
    let pool: Vec<&KohadaCue> = ks
        .pages
        .iter()
        .flat_map(|p| p.cues.iter())
        .filter(|c| !c.empty && c.row == row)
        .collect();
    if !pool.is_empty() {
        let c = pool[offset % pool.len()];
        return (c.page, c.slot, c.name.clone(), c.fade_beats, c.delay_spread);
    }
    (0, row * 8, format!("{} 1", ROW_META[row.min(3)].name), 4.0, 0.0)
}

fn pick_hit(ks: &KohadaShow, offset: usize) -> (usize, usize, String) {
    let pool: Vec<&KohadaHit> = ks
        .pages
        .iter()
        .flat_map(|p| p.hits.iter())
        .filter(|h| !h.empty)
        .collect();
    if !pool.is_empty() {
        let h = pool[offset % pool.len()];
        return (h.page, h.index, h.name.clone());
    }
    (0, offset % 8, format!("HIT {}", (offset % 8) + 1))
}

pub fn expand_metal_macro(
    macro_id: &str,
    anchor_time: f64,
    bpm: f64,
    duration: f64,
    ks: &KohadaShow,
) -> Vec<ShowEvent> {
    let safe_bpm = bpm.clamp(50.0, 240.0);
    let beat = 60.0 / safe_bpm;
    let max_t = duration.max(10.0);
    let clamp = |t: f64| ((t.clamp(0.0, max_t - 0.05)) * 1000.0).round() / 1000.0;
    let ts = now_millis();
    let seq = std::cell::Cell::new(0usize);
    let next_id = |tag: &str| {
        let n = seq.get() + 1;
        seq.set(n);
        format!("evt_mac_{}_{}_{}", ts, tag, n)
    };

    let cue_ev = |row: usize, t: f64, dur: f64, off: usize, fo: Option<usize>| {
        let (page, slot, name, fb, ds) = pick_cue(ks, row, off);
        let rm = &ROW_META[row.min(3)];
        ShowEvent {
            id: next_id("c"),
            kind: "cue".into(),
            lane: "cues".into(),
            label: name,
            color: format!("#{:06x}", rm.hex),
            time: clamp(t),
            duration: dur,
            page: Some(page),
            slot: Some(slot),
            category: Some(rm.name.into()),
            hit_index: None,
            accent_index: None,
            color_index: None,
            fade_index: None,
            fade_override: fo,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: Some(fb),
            delay_spread: Some(ds),
        }
    };

    let hit_ev = |t: f64, dur: f64, off: usize| {
        let (page, idx, name) = pick_hit(ks, off);
        ShowEvent {
            id: next_id("h"),
            kind: "hit".into(),
            lane: "hits".into(),
            label: name,
            color: "#06b6d4".into(),
            time: clamp(t),
            duration: dur,
            page: Some(page),
            slot: None,
            category: None,
            hit_index: Some(idx),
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
        }
    };

    let acc_ev = |idx: usize, t: f64, dur: f64| ShowEvent {
        id: next_id("a"),
        kind: "accent".into(),
        lane: "hits".into(),
        label: ACCENTS[idx].name.into(),
        color: format!("#{:06x}", ACCENTS[idx].hex),
        time: clamp(t),
        duration: dur,
        page: None,
        slot: None,
        category: None,
        hit_index: None,
        accent_index: Some(idx),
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

    let col_ev = |idx: usize, t: f64| ShowEvent {
        id: next_id("col"),
        kind: "color".into(),
        lane: "colors".into(),
        label: COLOR_CHIPS[idx].name.into(),
        color: format!("#{:06x}", COLOR_CHIPS[idx].hex),
        time: clamp(t),
        duration: 1.4,
        page: None,
        slot: None,
        category: None,
        hit_index: None,
        accent_index: None,
        color_index: Some(idx),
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

    let spd_ev = |idx: usize, t: f64| ShowEvent {
        id: next_id("sp"),
        kind: "speed".into(),
        lane: "fx".into(),
        label: format!("Speed {}", SPEED_PRESETS[idx]),
        color: "#6366f1".into(),
        time: clamp(t),
        duration: 0.9,
        page: None,
        slot: None,
        category: None,
        hit_index: None,
        accent_index: None,
        color_index: None,
        fade_index: None,
        fade_override: None,
        speed_index: Some(idx),
        mute_index: None,
        master_value: None,
        bpm: None,
        taps: None,
        fade_beats: None,
        delay_spread: None,
    };

    let gm_ev = |pct: u8, t: f64| ShowEvent {
        id: next_id("gm"),
        kind: "master".into(),
        lane: "fx".into(),
        label: format!("Master {}%", pct),
        color: "#10b981".into(),
        time: clamp(t),
        duration: 0.9,
        page: None,
        slot: None,
        category: None,
        hit_index: None,
        accent_index: None,
        color_index: None,
        fade_index: None,
        fade_override: None,
        speed_index: None,
        mute_index: None,
        master_value: Some(pct),
        bpm: None,
        taps: None,
        fade_beats: None,
        delay_spread: None,
    };

    let t = clamp(anchor_time);
    match macro_id {
        "breakdown-blackout-drop" => {
            let lead = (beat * 0.75).clamp(0.24, 0.42);
            let bo_on = (t - lead).max(0.0);
            let bo_off = (t - 0.04).max(bo_on + 0.12);
            vec![acc_ev(1, bo_on, 0.2), acc_ev(1, bo_off, 0.2), cue_ev(2, t, 2.5, 2, Some(0)), hit_ev(t, 0.85, 0)]
        }
        "stomp-cascade-4" => {
            let step = beat.max(0.35);
            vec![
                hit_ev(t, (step * 0.65).min(0.5), 0),
                hit_ev(t + step, (step * 0.65).min(0.5), 1),
                hit_ev(t + step * 2.0, (step * 0.65).min(0.5), 2),
                hit_ev(t + step * 3.0, (step * 0.65).min(0.5), 3),
                acc_ev(2, t + step * 3.5, (beat * 2.0).min(1.2)),
            ]
        }
        "riser-strobe-build" => {
            vec![cue_ev(1, t, 2.2, 0, Some(1)), acc_ev(2, t + beat * 4.0, (beat * 3.0).clamp(0.8, 1.6))]
        }
        "whiteout-blinder" => vec![acc_ev(0, t, 0.35), acc_ev(0, t + 0.35, 0.25)],
        "halftime-stomp-shift" => vec![spd_ev(0, t), col_ev(0, t), cue_ev(2, t, 2.5, 3, Some(0)), hit_ev(t, 0.85, 1)],
        "chorus-lift" => vec![gm_ev(100, t), col_ev(8, t), cue_ev(2, t, 2.5, 0, Some(0)), hit_ev(t, 0.7, 0)],
        "quiet-bridge" => vec![spd_ev(0, t), gm_ev(65, t), col_ev(4, t), cue_ev(0, t, 2.5, 0, Some(2))],
        "clean-outro" => vec![
            cue_ev(0, t, 2.5, 1, Some(2)),
            gm_ev(0, t + 2.5),
            ShowEvent {
                id: next_id("rel"),
                kind: "release".into(),
                lane: "fx".into(),
                label: "RELEASE ALL".into(),
                color: "#ef4444".into(),
                time: clamp(t + 3.5),
                duration: 0.7,
                page: None,
                slot: None,
                category: None,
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
                fade_beats: None,
                delay_spread: None,
            },
        ],
        _ => vec![],
    }
}

pub fn generate_auto_show_plan(
    sections: &[SongSection],
    bpm: f64,
    duration: f64,
    ks: &KohadaShow,
) -> Vec<ShowEvent> {
    let ts = now_millis();
    let mut events = vec![ShowEvent {
        id: format!("evt_auto_rel_{}", ts),
        kind: "release".into(),
        lane: "fx".into(),
        label: "RELEASE ALL".into(),
        color: "#ef4444".into(),
        time: 0.0,
        duration: 0.7,
        page: None,
        slot: None,
        category: None,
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
        fade_beats: None,
        delay_spread: None,
    }];

    let beat = 60.0 / bpm.clamp(60.0, 220.0);
    for (idx, sec) in sections.iter().enumerate() {
        let meta = get_section_type_meta(sec.role.as_deref().unwrap_or(&sec.name));
        let (page, slot, name, fb, ds) = pick_cue(ks, meta.default_row, idx);
        let rm = &ROW_META[meta.default_row.min(3)];
        let fade_override = match meta.transition {
            "snap" | "blackout-snap" => Some(0),
            "fast" => Some(1),
            "slow" => Some(2),
            _ => None,
        };
        let t = (sec.start + if idx == 0 { 0.05 } else { 0.0 }).min((duration - 0.1).max(0.0));

        events.push(ShowEvent {
            id: format!("evt_auto_gm_{}_{}", ts, idx),
            kind: "master".into(),
            lane: "fx".into(),
            label: format!("Master {}%", meta.master_pct),
            color: "#10b981".into(),
            time: t,
            duration: 0.9,
            page: None,
            slot: None,
            category: None,
            hit_index: None,
            accent_index: None,
            color_index: None,
            fade_index: None,
            fade_override: None,
            speed_index: None,
            mute_index: None,
            master_value: Some(meta.master_pct),
            bpm: None,
            taps: None,
            fade_beats: None,
            delay_spread: None,
        });

        events.push(ShowEvent {
            id: format!("evt_auto_cue_{}_{}", ts, idx),
            kind: "cue".into(),
            lane: "cues".into(),
            label: name,
            color: format!("#{:06x}", rm.hex),
            time: t,
            duration: (sec.end - sec.start).max(1.5),
            page: Some(page),
            slot: Some(slot),
            category: Some(rm.name.into()),
            hit_index: None,
            accent_index: None,
            color_index: None,
            fade_index: None,
            fade_override,
            speed_index: None,
            mute_index: None,
            master_value: None,
            bpm: None,
            taps: None,
            fade_beats: Some(fb),
            delay_spread: Some(ds),
        });

        let color_idx = match meta.id {
            "intro" | "bridge" => Some(4), // Cyan
            "clean-verse" => Some(8),      // Warm White
            "pre-chorus" => Some(1),       // Orange
            "chorus" => Some(6),           // Magenta
            "breakdown" | "mega-breakdown" => Some(0), // Red
            "solo" => Some(7),             // Purple
            _ => None,
        };
        if let Some(ci) = color_idx {
            events.push(ShowEvent {
                id: format!("evt_auto_col_{}_{}", ts, idx),
                kind: "color".into(),
                lane: "colors".into(),
                label: COLOR_CHIPS[ci].name.into(),
                color: format!("#{:06x}", COLOR_CHIPS[ci].hex),
                time: t,
                duration: 1.4,
                page: None,
                slot: None,
                category: None,
                hit_index: None,
                accent_index: None,
                color_index: Some(ci),
                fade_index: None,
                fade_override: None,
                speed_index: None,
                mute_index: None,
                master_value: None,
                bpm: None,
                taps: None,
                fade_beats: None,
                delay_spread: None,
            });
        }

        if meta.energy >= 4 {
            let (hp, hi, hname) = pick_hit(ks, idx);
            events.push(ShowEvent {
                id: format!("evt_auto_hit_{}_{}", ts, idx),
                kind: "hit".into(),
                lane: "hits".into(),
                label: hname,
                color: "#06b6d4".into(),
                time: t,
                duration: (beat * 1.5).clamp(0.4, 1.0),
                page: Some(hp),
                slot: None,
                category: None,
                hit_index: Some(hi),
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
            });
        }
    }

    sort_show_events(&events)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::midi_exporter::build_midi_file_bytes;
    use crate::models::MidiMap;

    #[test]
    fn test_parse_external_sections_ranges() {
        let raw = "BPM: 145\n0:00 - 0:18 Synth Intro\n0:18 - 0:38 Chorus 1\n0:38 - 1:00 Breakdown\n";
        let (bpm, sections) = parse_external_sections(raw, 65.0).unwrap();
        assert_eq!(bpm, Some(145.0));
        assert_eq!(sections.len(), 3);
        assert_eq!(sections[0].name, "Synth Intro");
        assert_eq!(sections[2].role.as_deref(), Some("breakdown"));
    }

    #[test]
    fn test_auto_plan_and_midi_export() {
        let ks = KohadaShow::fallback();
        let (_, sections) =
            parse_external_sections("0:00 - 0:16 Intro\n0:16 - 0:40 Chorus 1\n", 45.0).unwrap();
        let events = generate_auto_show_plan(&sections, 140.0, 45.0, &ks);
        assert!(events.len() >= 5);

        let mut show = Show::empty();
        show.title = "Test Show".into();
        show.bpm = 140.0;
        show.duration = 45.0;
        show.sections = sections;
        show.events = events;

        let report = validate_show(&show, &ks);
        assert_eq!(report.errors, 0);

        let bytes = build_midi_file_bytes(&show, &MidiMap::default());
        assert_eq!(&bytes[0..4], b"MThd");
        assert_eq!(&bytes[14..18], b"MTrk");
    }
}
