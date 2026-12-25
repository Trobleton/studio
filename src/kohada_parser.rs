use crate::models::{AtlasInfo, KohadaCue, KohadaHit, KohadaPage, KohadaShow, SpriteRect, UserAtlasEntry};
use anyhow::{anyhow, Context, Result};
use gpui::RenderImage;
use image::Frame;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

const ROW_CATEGORIES: [&str; 4] = ["AMBIENT", "BUILD", "DROP", "GROOVE"];

#[derive(Debug, Clone)]
struct ParsedAtlas {
    guid: String,
    png_path: PathBuf,
    mtime_ms: u64,
    sprite_count: usize,
    sprites_by_id: HashMap<String, SpriteRect>,
    sprites_by_name: HashMap<String, SpriteRect>,
}

#[derive(Debug, Default, Clone)]
struct CueMeta {
    fade_beats: f64,
    delay_spread: f64,
    dark_move: bool,
    sequence_step_beats: Vec<f64>,
    sequence_loop: bool,
    cue_strobe_hz: f64,
    cue_gain: f64,
    rhythm: i32,
    rhythm_beats: f64,
    rhythm_depth: f64,
    par_breath_beats: f64,
    laser_pan_swing: bool,
    laser_multicolor: bool,
}

impl CueMeta {
    fn new_default() -> Self {
        Self {
            fade_beats: 4.0,
            sequence_loop: true,
            cue_gain: 1.0,
            ..Default::default()
        }
    }
}

fn read_png_dimensions(png_path: &Path) -> Result<(u32, u32)> {
    let mut f = File::open(png_path)?;
    let mut buf = [0u8; 24];
    f.read_exact(&mut buf)?;
    let w = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
    let h = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
    Ok((w, h))
}

fn find_atlas_meta_files(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        if depth > 5 || !dir.exists() {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_dir() {
                walk(&p, depth + 1, out);
            } else if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                if name.ends_with("CueDiagramAtlas.png.meta") {
                    out.push(p);
                }
            }
        }
    }
    for r in roots {
        walk(r, 0, &mut out);
    }
    out
}

fn parse_sprite_meta(meta_path: &Path) -> Option<ParsedAtlas> {
    let meta_str = meta_path.to_string_lossy();
    let png_str = meta_str.strip_suffix(".meta")?;
    let png_path = PathBuf::from(png_str);
    if !png_path.exists() {
        return None;
    }

    let text = fs::read_to_string(meta_path).ok()?;
    let guid_re = Regex::new(r"(?m)^guid:\s*([a-f0-9]+)").ok()?;
    let guid = guid_re.captures(&text)?.get(1)?.as_str().trim().to_string();

    let mtime_ms = fs::metadata(&png_path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let (atlas_w, atlas_h) = read_png_dimensions(&png_path).ok()?;
    let mut sprites_by_id = HashMap::new();
    let mut sprites_by_name = HashMap::new();

    if let Some(sheet_idx) = text.find("  spriteSheet:") {
        let sheet_text = &text[sheet_idx..];
        let name_re = Regex::new(r"      name:\s*(.+)").ok()?;
        let x_re = Regex::new(r"        x:\s*([0-9.\-]+)").ok()?;
        let y_re = Regex::new(r"        y:\s*([0-9.\-]+)").ok()?;
        let w_re = Regex::new(r"        width:\s*([0-9.\-]+)").ok()?;
        let h_re = Regex::new(r"        height:\s*([0-9.\-]+)").ok()?;
        let id_re = Regex::new(r"      internalID:\s*(-?\d+)").ok()?;

        for block in sheet_text.split("\n    - serializedVersion:").skip(1) {
            let x = x_re
                .captures(block)
                .and_then(|c| c.get(1)?.as_str().trim().parse::<f64>().ok());
            let y_bot = y_re
                .captures(block)
                .and_then(|c| c.get(1)?.as_str().trim().parse::<f64>().ok());
            let w = w_re
                .captures(block)
                .and_then(|c| c.get(1)?.as_str().trim().parse::<f64>().ok());
            let h = h_re
                .captures(block)
                .and_then(|c| c.get(1)?.as_str().trim().parse::<f64>().ok());

            if let (Some(x), Some(y_bot), Some(w), Some(h)) = (x, y_bot, w, h) {
                let x = x.round().max(0.0) as u32;
                let y_bot = y_bot.round().max(0.0) as u32;
                let width = w.round().max(1.0) as u32;
                let height = h.round().max(1.0) as u32;
                let y_top = atlas_h.saturating_sub(y_bot + height);
                let name = name_re
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().trim().to_string())
                    .unwrap_or_default();

                let sprite = SpriteRect {
                    guid: guid.clone(),
                    x,
                    y_top,
                    width,
                    height,
                    atlas_w,
                    atlas_h,
                    v: mtime_ms,
                };
                if let Some(id_m) = id_re.captures(block).and_then(|c| c.get(1)) {
                    sprites_by_id.insert(id_m.as_str().trim().to_string(), sprite.clone());
                }
                if !name.is_empty() {
                    sprites_by_name.insert(name, sprite);
                }
            }
        }
    }

    let sprite_count = sprites_by_name.len();
    Some(ParsedAtlas {
        guid,
        png_path,
        mtime_ms,
        sprite_count,
        sprites_by_id,
        sprites_by_name,
    })
}

fn find_sprite_in_atlas(atlas: &ParsedAtlas, cue_id: &str, display_name: &str) -> Option<SpriteRect> {
    let mut candidates = Vec::new();
    if !cue_id.is_empty() {
        candidates.push(format!("CueDiagram_{}", cue_id));
        candidates.push(cue_id.to_string());
        if let Some(stripped) = cue_id.strip_prefix("Cue_") {
            candidates.push(format!("CueDiagram_{}", stripped));
            candidates.push(stripped.to_string());
        }
    }
    if !display_name.is_empty() {
        let clean: String = display_name.chars().filter(|c| !c.is_whitespace()).collect();
        candidates.push(format!("CueDiagram_{}", clean));
        candidates.push(clean);
    }
    for key in candidates {
        if let Some(sp) = atlas.sprites_by_name.get(&key) {
            return Some(sp.clone());
        }
    }
    None
}

fn clean_yaml_string(raw: &str) -> String {
    let s = raw.trim();
    if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
        if s.len() >= 2 {
            return s[1..s.len() - 1].to_string();
        }
    }
    s.to_string()
}

fn summarize_behavior(meta: &CueMeta) -> (String, f64, String) {
    let total_beats: f64 = meta.sequence_step_beats.iter().sum();
    let total_beats = (total_beats * 100.0).round() / 100.0;
    let has_steps = !meta.sequence_step_beats.is_empty() && total_beats > 0.0;
    let play_mode = if has_steps {
        if meta.sequence_loop {
            "loop"
        } else {
            "oneshot"
        }
    } else {
        "hold"
    };
    let mut parts = Vec::new();
    match play_mode {
        "loop" => parts.push(format!(
            "Loops {}-step sequence ({} bt)",
            meta.sequence_step_beats.len(),
            total_beats
        )),
        "oneshot" => parts.push(format!(
            "One-shot {}-step ({} bt) -> holds last look",
            meta.sequence_step_beats.len(),
            total_beats
        )),
        _ => parts.push("Static hold look".to_string()),
    }
    if meta.cue_strobe_hz > 0.0 {
        parts.push(format!("Strobe {:.1}Hz", meta.cue_strobe_hz));
    }
    if meta.rhythm > 0 && meta.rhythm_depth > 0.0 {
        parts.push(format!("Pulse {}bt", if meta.rhythm_beats > 0.0 { meta.rhythm_beats } else { 1.0 }));
    }
    if meta.par_breath_beats > 0.0 {
        parts.push(format!("Breath {}bt", meta.par_breath_beats));
    }
    if meta.dark_move {
        parts.push("Dark Move".to_string());
    }
    if meta.laser_pan_swing {
        parts.push("Laser Swing".to_string());
    }
    (play_mode.to_string(), total_beats, parts.join(" · "))
}

pub fn parse_kohada_show_asset(
    file_path: &Path,
    prefer_latest_user_atlas: bool,
    atlas_override_path: Option<&str>,
) -> Result<KohadaShow> {
    if !file_path.exists() {
        return Err(anyhow!("File not found: {}", file_path.display()));
    }

    let meta = fs::metadata(file_path)?;
    let size = meta.len();
    let tail_size = size.min(3 * 1024 * 1024);

    let mut f = File::open(file_path)?;
    f.seek(SeekFrom::Start(size - tail_size))?;
    let mut buf = vec![0u8; tail_size as usize];
    f.read_exact(&mut buf)?;
    let mut text = String::from_utf8_lossy(&buf).into_owned();

    let mut idx = text.find("\n  panelPages:");
    if idx.is_none() {
        text = fs::read_to_string(file_path)?;
        idx = text.find("\n  panelPages:");
    }
    let idx = idx.ok_or_else(|| anyhow!("Could not find panelPages in Unity .asset file"))?;

    // Parse `cues:` metadata
    let mut cue_meta_by_name: HashMap<String, CueMeta> = HashMap::new();
    if let Some(cues_idx) = text.find("\n  cues:") {
        if cues_idx < idx {
            let cues_chunk = &text[cues_idx + 1..idx];
            let mut cur_name: Option<String> = None;
            let mut in_step_beats = false;

            for line in cues_chunk.lines().skip(1) {
                if let Some(rest) = line.strip_prefix("  - name:") {
                    let name = clean_yaml_string(rest);
                    in_step_beats = false;
                    if !name.is_empty() {
                        cue_meta_by_name.insert(name.clone(), CueMeta::new_default());
                        cur_name = Some(name);
                    } else {
                        cur_name = None;
                    }
                    continue;
                }
                let Some(ref name) = cur_name else { continue };
                let Some(m) = cue_meta_by_name.get_mut(name) else { continue };

                if line.starts_with("    sequenceStepBeats:") {
                    in_step_beats = true;
                    continue;
                }
                if in_step_beats {
                    if let Some(rest) = line.strip_prefix("    - ") {
                        if let Ok(v) = rest.trim().parse::<f64>() {
                            if v > 0.0 {
                                m.sequence_step_beats.push(v);
                            }
                        }
                        continue;
                    }
                    in_step_beats = false;
                }

                if let Some(rest) = line.strip_prefix("    fadeBeats:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.fade_beats = v;
                    }
                } else if let Some(rest) = line.strip_prefix("    delaySpread:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.delay_spread = v;
                    }
                } else if let Some(rest) = line.strip_prefix("    darkMove:") {
                    m.dark_move = rest.trim() == "1";
                } else if let Some(rest) = line.strip_prefix("    sequenceLoop:") {
                    m.sequence_loop = rest.trim() == "1";
                } else if let Some(rest) = line.strip_prefix("    cueStrobeHz:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.cue_strobe_hz = (v * 10.0).round() / 10.0;
                    }
                } else if let Some(rest) = line.strip_prefix("    cueGain:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.cue_gain = (v * 100.0).round() / 100.0;
                    }
                } else if let Some(rest) = line.strip_prefix("    rhythm:") {
                    if let Ok(v) = rest.trim().parse::<i32>() {
                        m.rhythm = v;
                    }
                } else if let Some(rest) = line.strip_prefix("    rhythmBeats:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.rhythm_beats = v;
                    }
                } else if let Some(rest) = line.strip_prefix("    rhythmDepth:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.rhythm_depth = (v * 100.0).round() / 100.0;
                    }
                } else if let Some(rest) = line.strip_prefix("    parBreathBeats:") {
                    if let Ok(v) = rest.trim().parse::<f64>() {
                        m.par_breath_beats = v;
                    }
                } else if let Some(rest) = line.strip_prefix("    laserPanSwing:") {
                    m.laser_pan_swing = rest.trim() == "1";
                } else if let Some(rest) = line.strip_prefix("    laserMulticolor:") {
                    m.laser_multicolor = rest.trim() == "1";
                }
            }
        }
    }

    // Parse `panelPages:`
    struct RawPage {
        name: String,
        slots: Vec<String>,
        slot_names: Vec<String>,
        hits: Vec<String>,
        hit_names: Vec<String>,
        glyphs: Vec<Option<(String, String)>>, // (fileID, guid)
    }

    let mut raw_pages: Vec<RawPage> = Vec::new();
    let mut cur_list: Option<&str> = None;
    let fid_re = Regex::new(r"fileID:\s*(-?\d+)")?;
    let gid_re = Regex::new(r"guid:\s*([a-f0-9]+)")?;

    for line in text[idx + 1..].lines().skip(1) {
        if line.starts_with("  ")
            && !line.starts_with("  - ")
            && !line.starts_with("   ")
            && line.chars().nth(2).map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false)
        {
            break;
        }
        if let Some(rest) = line.strip_prefix("  - name:") {
            let n = clean_yaml_string(rest);
            let name = if n.is_empty() {
                format!("PAGE {}", raw_pages.len() + 1)
            } else {
                n
            };
            raw_pages.push(RawPage {
                name,
                slots: Vec::new(),
                slot_names: Vec::new(),
                hits: Vec::new(),
                hit_names: Vec::new(),
                glyphs: Vec::new(),
            });
            cur_list = None;
            continue;
        }
        let Some(page) = raw_pages.last_mut() else { continue };

        if line.starts_with("    slots:") {
            cur_list = Some("slots");
            continue;
        } else if line.starts_with("    slotNames:") {
            cur_list = Some("slotNames");
            continue;
        } else if line.starts_with("    hits:") {
            cur_list = Some("hits");
            continue;
        } else if line.starts_with("    hitNames:") {
            cur_list = Some("hitNames");
            continue;
        } else if line.starts_with("    glyphs:") {
            cur_list = Some("glyphs");
            continue;
        } else if line.starts_with("    glyphColors:") {
            cur_list = None;
            continue;
        }

        if let (Some(list_name), Some(rest)) = (cur_list, line.strip_prefix("    - ")) {
            match list_name {
                "slots" => page.slots.push(clean_yaml_string(rest)),
                "slotNames" => page.slot_names.push(clean_yaml_string(rest)),
                "hits" => page.hits.push(clean_yaml_string(rest)),
                "hitNames" => page.hit_names.push(clean_yaml_string(rest)),
                "glyphs" => {
                    let fid = fid_re.captures(rest).and_then(|c| c.get(1)).map(|m| m.as_str().to_string());
                    let gid = gid_re.captures(rest).and_then(|c| c.get(1)).map(|m| m.as_str().to_string());
                    page.glyphs.push(fid.zip(gid));
                }
                _ => {}
            }
        }
    }

    // Discover CueDiagramAtlas files near the asset
    let asset_dir = file_path.parent().unwrap_or_else(|| Path::new("."));
    let mut roots_set = HashSet::new();
    roots_set.insert(asset_dir.to_path_buf());
    roots_set.insert(asset_dir.join("Diagrams"));

    let mut user_root: Option<PathBuf> = None;
    let mut cur = asset_dir.to_path_buf();
    for _ in 0..6 {
        if cur
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("assets"))
            .unwrap_or(false)
        {
            roots_set.insert(cur.join("KHDakaKohada").join("KohadaLX").join("Core").join("Presets").join("Diagrams"));
            let ur = cur.join("KohadaLXUser");
            roots_set.insert(ur.clone());
            user_root = Some(ur);
            break;
        }
        if let Some(parent) = cur.parent() {
            cur = parent.to_path_buf();
        } else {
            break;
        }
    }

    let roots: Vec<PathBuf> = roots_set.into_iter().collect();
    let meta_files = find_atlas_meta_files(&roots);

    let mut by_guid: HashMap<String, ParsedAtlas> = HashMap::new();
    let mut by_cue_name: HashMap<String, SpriteRect> = HashMap::new();
    let mut user_atlases: Vec<ParsedAtlas> = Vec::new();

    for mf in meta_files {
        if let Some(parsed) = parse_sprite_meta(&mf) {
            let is_user = user_root.as_ref().map(|ur| {
                parsed
                    .png_path
                    .to_string_lossy()
                    .to_lowercase()
                    .starts_with(&ur.to_string_lossy().to_lowercase())
            }).unwrap_or(false);
            if is_user && parsed.sprite_count > 0 {
                user_atlases.push(parsed.clone());
            }
            for (sp_name, sp) in &parsed.sprites_by_name {
                let short = sp_name.strip_prefix("CueDiagram_").unwrap_or(sp_name).to_string();
                by_cue_name.entry(short).or_insert_with(|| sp.clone());
            }
            by_guid.insert(parsed.guid.clone(), parsed);
        }
    }
    user_atlases.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));

    let mut override_atlas: Option<ParsedAtlas> = None;
    if let Some(raw) = atlas_override_path {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let meta_p = if trimmed.ends_with(".meta") {
                PathBuf::from(trimmed)
            } else {
                PathBuf::from(format!("{}.meta", trimmed))
            };
            if let Some(parsed) = parse_sprite_meta(&meta_p) {
                by_guid.insert(parsed.guid.clone(), parsed.clone());
                override_atlas = Some(parsed);
            }
        }
    }

    let preferred_atlas = override_atlas
        .clone()
        .or_else(|| if prefer_latest_user_atlas { user_atlases.first().cloned() } else { None });

    let mut used_atlases: HashMap<String, String> = HashMap::new();
    let mut preferred_matched_count = 0usize;
    let mut total_resolved_sprites = 0usize;

    let mut resolve_sprite = |glyph_ref: Option<&(String, String)>, cue_id: &str, display_name: &str| -> Option<SpriteRect> {
        let mut sp: Option<SpriteRect> = None;
        let mut from_preferred = false;

        if let Some(ref pref) = preferred_atlas {
            if let Some(found) = find_sprite_in_atlas(pref, cue_id, display_name) {
                sp = Some(found);
                from_preferred = true;
            }
        }
        if sp.is_none() {
            if let Some((fid, gid)) = glyph_ref {
                if let Some(atlas) = by_guid.get(gid) {
                    sp = atlas.sprites_by_id.get(fid).cloned();
                }
            }
        }
        if sp.is_none() && !cue_id.is_empty() {
            sp = by_cue_name
                .get(cue_id)
                .or_else(|| by_cue_name.get(cue_id.strip_prefix("Cue_").unwrap_or(cue_id)))
                .cloned();
        }
        if let Some(s) = sp {
            if let Some(owner) = by_guid.get(&s.guid) {
                used_atlases.insert(s.guid.clone(), owner.png_path.to_string_lossy().into_owned());
                total_resolved_sprites += 1;
                if from_preferred {
                    preferred_matched_count += 1;
                }
                return Some(s);
            }
        }
        None
    };

    let pages: Vec<KohadaPage> = raw_pages
        .into_iter()
        .enumerate()
        .map(|(page_idx, p)| {
            let mut cues = Vec::with_capacity(32);
            for slot in 0..32 {
                let row = slot / 8;
                let col = slot % 8;
                let cue_id = p.slots.get(slot).cloned().unwrap_or_default();
                let slot_name = p.slot_names.get(slot).cloned().unwrap_or_default();
                let empty = cue_id.is_empty() && slot_name.is_empty();
                let display_name = if !slot_name.is_empty() {
                    slot_name
                } else if !cue_id.is_empty() {
                    cue_id.clone()
                } else {
                    format!("Cue {}", slot + 1)
                };
                let meta = cue_meta_by_name
                    .get(&cue_id)
                    .cloned()
                    .unwrap_or_else(CueMeta::new_default);
                let (play_mode, seq_total, summary) = summarize_behavior(&meta);
                let glyph = p.glyphs.get(slot).and_then(|g| g.as_ref());
                let sprite = resolve_sprite(glyph, &cue_id, &display_name);

                cues.push(KohadaCue {
                    page: page_idx,
                    slot,
                    row,
                    col,
                    category: ROW_CATEGORIES.get(row).copied().unwrap_or("AMBIENT").to_string(),
                    cue_id,
                    name: display_name,
                    empty,
                    fade_beats: meta.fade_beats,
                    delay_spread: meta.delay_spread,
                    dark_move: meta.dark_move,
                    sequence_step_beats: meta.sequence_step_beats,
                    sequence_total_beats: seq_total,
                    sequence_loop: meta.sequence_loop,
                    play_mode,
                    cue_strobe_hz: meta.cue_strobe_hz,
                    cue_gain: meta.cue_gain,
                    rhythm: meta.rhythm,
                    rhythm_beats: meta.rhythm_beats,
                    rhythm_depth: meta.rhythm_depth,
                    par_breath_beats: meta.par_breath_beats,
                    laser_pan_swing: meta.laser_pan_swing,
                    laser_multicolor: meta.laser_multicolor,
                    behavior_summary: summary,
                    sprite,
                });
            }

            let mut hits = Vec::with_capacity(8);
            for h in 0..8 {
                let hit_id = p.hits.get(h).cloned().unwrap_or_default();
                let hit_name = p.hit_names.get(h).cloned().unwrap_or_default();
                let empty = hit_id.is_empty() && hit_name.is_empty();
                let display_name = if !hit_name.is_empty() {
                    hit_name
                } else if !hit_id.is_empty() {
                    hit_id.clone()
                } else {
                    format!("HIT {}", h + 1)
                };
                let meta = cue_meta_by_name.get(&hit_id);
                let glyph = p.glyphs.get(32 + h).and_then(|g| g.as_ref());
                let sprite = resolve_sprite(glyph, &hit_id, &display_name);
                hits.push(KohadaHit {
                    page: page_idx,
                    index: h,
                    cue_id: hit_id,
                    name: display_name,
                    empty,
                    fade_beats: meta.map(|m| m.fade_beats).unwrap_or(0.0),
                    delay_spread: meta.map(|m| m.delay_spread).unwrap_or(0.0),
                    sprite,
                });
            }

            KohadaPage {
                index: page_idx,
                name: p.name,
                cues,
                hits,
            }
        })
        .collect();

    let mode = if override_atlas.is_some() {
        "custom"
    } else if preferred_atlas.is_some() {
        "latest-user"
    } else {
        "asset-default"
    };

    let show_name = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("KohadaShow")
        .to_string();

    let available_user_atlases = user_atlases
        .iter()
        .map(|a| UserAtlasEntry {
            path: a.png_path.to_string_lossy().into_owned(),
            guid: a.guid.clone(),
            mtime_ms: a.mtime_ms,
            sprite_count: a.sprite_count,
            folder: a
                .png_path
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("UserAtlas")
                .to_string(),
        })
        .collect();

    Ok(KohadaShow {
        source_path: file_path.to_string_lossy().into_owned(),
        show_name,
        pages,
        atlases: used_atlases,
        atlas_info: AtlasInfo {
            mode: mode.to_string(),
            active_atlas_path: preferred_atlas.as_ref().map(|a| a.png_path.to_string_lossy().into_owned()),
            active_atlas_mtime_ms: preferred_atlas.as_ref().map(|a| a.mtime_ms),
            override_path: atlas_override_path.map(|s| s.to_string()),
            prefer_latest_user_atlas,
            matched_preferred_sprites: preferred_matched_count,
            total_resolved_sprites,
            available_user_atlases,
        },
    })
}

/// Caches decoded atlas PNGs and cropped GPUI `RenderImage` tiles for instant 120 FPS stage previews.
#[derive(Default)]
pub struct AtlasImageCache {
    decoded_atlases: HashMap<String, image::RgbaImage>,
    cropped_sprites: HashMap<(String, u32, u32, u32, u32), Arc<RenderImage>>,
}

impl AtlasImageCache {
    pub fn clear(&mut self) {
        self.decoded_atlases.clear();
        self.cropped_sprites.clear();
    }

    pub fn get_sprite_image(
        &mut self,
        sprite: &SpriteRect,
        atlases: &HashMap<String, String>,
    ) -> Option<Arc<RenderImage>> {
        let key = (sprite.guid.clone(), sprite.x, sprite.y_top, sprite.width, sprite.height);
        if let Some(img) = self.cropped_sprites.get(&key) {
            return Some(img.clone());
        }

        if !self.decoded_atlases.contains_key(&sprite.guid) {
            let png_path = atlases.get(&sprite.guid)?;
            let loaded = image::open(png_path).with_context(|| format!("Failed opening {}", png_path)).ok()?;
            self.decoded_atlases.insert(sprite.guid.clone(), loaded.to_rgba8());
        }

        let atlas = self.decoded_atlases.get(&sprite.guid)?;
        let x = sprite.x.min(atlas.width().saturating_sub(1));
        let y = sprite.y_top.min(atlas.height().saturating_sub(1));
        let w = sprite.width.min(atlas.width().saturating_sub(x)).max(1);
        let h = sprite.height.min(atlas.height().saturating_sub(y)).max(1);

        let mut cropped = image::imageops::crop_imm(atlas, x, y, w, h).to_image();
        // GPUI RenderImage expects BGRA pixel format
        for px in cropped.pixels_mut() {
            let r = px[0];
            px[0] = px[2];
            px[2] = r;
        }
        let render_img = Arc::new(RenderImage::new(vec![Frame::new(cropped)]));
        self.cropped_sprites.insert(key, render_img.clone());
        Some(render_img)
    }
}
