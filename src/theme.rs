use gpui::{Hsla, Rgba, rgb, rgba};

#[derive(Debug, Clone, Copy)]
pub struct ColorChip {
    pub index: usize,
    pub name: &'static str,
    pub hex: u32,
}

pub const COLOR_CHIPS: &[ColorChip] = &[
    ColorChip { index: 0, name: "Red", hex: 0xff0501 },
    ColorChip { index: 1, name: "Orange", hex: 0xff7a1a },
    ColorChip { index: 2, name: "Amber", hex: 0xffb020 },
    ColorChip { index: 3, name: "Green", hex: 0x21c05a },
    ColorChip { index: 4, name: "Cyan", hex: 0x1fc7d8 },
    ColorChip { index: 5, name: "Blue", hex: 0x2f6bff },
    ColorChip { index: 6, name: "Magenta", hex: 0xe0169b },
    ColorChip { index: 7, name: "Purple", hex: 0x7a1fe0 },
    ColorChip { index: 8, name: "Warm White", hex: 0xffc78c },
    ColorChip { index: 9, name: "Cool White", hex: 0xe6f0ff },
    ColorChip { index: 10, name: "Pink", hex: 0xff6fb5 },
    ColorChip { index: 11, name: "Color OFF", hex: 0x64748b },
];

#[derive(Debug, Clone, Copy)]
pub struct AccentDef {
    pub index: usize,
    pub id: &'static str,
    pub name: &'static str,
    pub is_hold: bool,
    pub hex: u32,
}

pub const ACCENTS: &[AccentDef] = &[
    AccentDef { index: 0, id: "white", name: "WHITE (House)", is_hold: false, hex: 0xf8fafc },
    AccentDef { index: 1, id: "blackout", name: "BLACKOUT", is_hold: false, hex: 0x1e293b },
    AccentDef { index: 2, id: "strobe", name: "STROBE (Hold)", is_hold: true, hex: 0x38bdf8 },
];

pub const FADE_PRESETS: &[(&str, &str)] = &[
    ("SNAP", "SNAP (0 bt)"),
    ("FAST", "FAST (0.5 bt)"),
    ("SLOW", "SLOW (8 bt)"),
    ("CUE", "CUE DEFAULT"),
];

pub const SPEED_PRESETS: &[&str] = &["0.5x", "1.0x", "2.0x"];

pub const GROUP_MUTES: &[&str] = &["Mute Grp 1", "Mute Grp 2", "Mute Grp 3", "Mute Grp 4"];

#[derive(Debug, Clone, Copy)]
pub struct RowMeta {
    pub row: usize,
    pub name: &'static str,
    pub hex: u32,
}

pub const ROW_META: &[RowMeta] = &[
    RowMeta { row: 0, name: "AMBIENT", hex: 0x38bdf8 },
    RowMeta { row: 1, name: "BUILD", hex: 0xf59e0b },
    RowMeta { row: 2, name: "DROP", hex: 0xf43f5e },
    RowMeta { row: 3, name: "GROOVE", hex: 0xa855f7 },
];

#[derive(Debug, Clone, Copy)]
pub struct SectionTypeMeta {
    pub id: &'static str,
    pub label: &'static str,
    pub color: &'static str,
    pub default_row: usize,
    pub energy: u8,
    pub feel: &'static str,
    pub transition: &'static str,
    pub master_pct: u8,
}

pub const SECTION_TYPES: &[SectionTypeMeta] = &[
    SectionTypeMeta { id: "intro", label: "Intro", color: "#38bdf8", default_row: 0, energy: 1, feel: "half", transition: "slow", master_pct: 65 },
    SectionTypeMeta { id: "clean-verse", label: "Clean Verse", color: "#93c5fd", default_row: 0, energy: 2, feel: "normal", transition: "smooth", master_pct: 78 },
    SectionTypeMeta { id: "heavy-verse", label: "Heavy Verse", color: "#818cf8", default_row: 3, energy: 3, feel: "normal", transition: "fast", master_pct: 90 },
    SectionTypeMeta { id: "riff", label: "Main Riff", color: "#f97316", default_row: 3, energy: 4, feel: "double", transition: "snap", master_pct: 95 },
    SectionTypeMeta { id: "pre-chorus", label: "Pre-Chorus", color: "#f59e0b", default_row: 1, energy: 3, feel: "normal", transition: "fast", master_pct: 92 },
    SectionTypeMeta { id: "chorus", label: "Chorus", color: "#ec4899", default_row: 2, energy: 4, feel: "normal", transition: "snap", master_pct: 100 },
    SectionTypeMeta { id: "breakdown", label: "Breakdown", color: "#ef4444", default_row: 2, energy: 5, feel: "half", transition: "snap", master_pct: 100 },
    SectionTypeMeta { id: "mega-breakdown", label: "Mega Break", color: "#b91c1c", default_row: 2, energy: 5, feel: "half", transition: "blackout-snap", master_pct: 100 },
    SectionTypeMeta { id: "solo", label: "Solo", color: "#a855f7", default_row: 3, energy: 4, feel: "double", transition: "fast", master_pct: 95 },
    SectionTypeMeta { id: "bridge", label: "Quiet Bridge", color: "#14b8a6", default_row: 0, energy: 1, feel: "half", transition: "smooth", master_pct: 65 },
    SectionTypeMeta { id: "hits", label: "Stomp Hits", color: "#fb923c", default_row: 2, energy: 4, feel: "normal", transition: "snap", master_pct: 100 },
    SectionTypeMeta { id: "outro", label: "Outro", color: "#64748b", default_row: 0, energy: 1, feel: "half", transition: "slow", master_pct: 55 },
];

pub fn get_section_type_meta(role_or_label: &str) -> &'static SectionTypeMeta {
    let lower = role_or_label.trim().to_lowercase();
    if let Some(d) = SECTION_TYPES.iter().find(|s| s.id == lower) {
        return d;
    }
    if (lower.contains("mega") || lower.contains("slam")) && lower.contains("break") {
        return &SECTION_TYPES[7];
    }
    if lower.contains("break") || lower.contains("chug") || lower.contains("blegh") {
        return &SECTION_TYPES[6];
    }
    if lower.contains("pre-chorus") || lower.contains("pre chorus") || lower.contains("build") || lower.contains("riser") {
        return &SECTION_TYPES[4];
    }
    if lower.contains("stomp") || lower.contains("hit") || lower.contains("slam") {
        return &SECTION_TYPES[10];
    }
    if lower.contains("chorus") || lower.contains("drop") || lower.contains("climax") {
        return &SECTION_TYPES[5];
    }
    if lower.contains("solo") || lower.contains("lead") || lower.contains("shred") {
        return &SECTION_TYPES[8];
    }
    if lower.contains("riff") || lower.contains("groove") || lower.contains("mosh") {
        return &SECTION_TYPES[3];
    }
    if lower.contains("bridge") || lower.contains("reprise") || lower.contains("interlude") || lower.contains("quiet") {
        if lower.contains("intro") {
            return &SECTION_TYPES[0];
        }
        if lower.contains("outro") {
            return &SECTION_TYPES[11];
        }
        return &SECTION_TYPES[9];
    }
    if lower.contains("outro") || lower.contains("fade") || lower.contains("ending") {
        return &SECTION_TYPES[11];
    }
    if lower.contains("intro") {
        return &SECTION_TYPES[0];
    }
    if lower.contains("verse") {
        if lower.contains("clean") || lower.contains("soft") || lower.contains("angelic") || lower.contains("acoustic") {
            return &SECTION_TYPES[1];
        }
        return &SECTION_TYPES[2];
    }
    &SECTION_TYPES[2]
}

#[derive(Debug, Clone, Copy)]
pub struct StudioTheme {
    pub id: &'static str,
    pub name: &'static str,
    pub subtitle: &'static str,
    pub swatches: [u32; 4],
    pub bg0: u32,
    pub bg1: u32,
    pub bg2: u32,
    pub bg3: u32,
    pub bg_sub: u32,
    pub bg_lcd: u32,
    pub border: u32,
    pub border_hi: u32,
    pub text0: u32,
    pub text1: u32,
    pub text2: u32,
    pub accent: u32,
    pub accent2: u32,
    pub btn_primary: u32,
}

fn mix_rgb(a: u32, b: u32, weight_b: f32) -> u32 {
    let r1 = ((a >> 16) & 0xff) as f32;
    let g1 = ((a >> 8) & 0xff) as f32;
    let b1 = (a & 0xff) as f32;
    let r2 = ((b >> 16) & 0xff) as f32;
    let g2 = ((b >> 8) & 0xff) as f32;
    let b2 = (b & 0xff) as f32;
    let w = weight_b.clamp(0.0, 1.0);
    let r = (r1 + (r2 - r1) * w).round() as u32;
    let g = (g1 + (g2 - g1) * w).round() as u32;
    let bl = (b1 + (b2 - b1) * w).round() as u32;
    (r << 16) | (g << 8) | bl
}

fn from_swatches(id: &'static str, name: &'static str, subtitle: &'static str, s: [u32; 4]) -> StudioTheme {
    let [light, soft, mid, deep] = s;
    StudioTheme {
        id,
        name,
        subtitle,
        swatches: s,
        bg0: mix_rgb(deep, 0x000000, 0.28),
        bg1: deep,
        bg2: mix_rgb(deep, mid, 0.22),
        bg3: mix_rgb(deep, mid, 0.38),
        bg_sub: mix_rgb(deep, 0x000000, 0.16),
        bg_lcd: mix_rgb(deep, 0x000000, 0.45),
        border: mix_rgb(deep, mid, 0.45),
        border_hi: mix_rgb(mid, soft, 0.32),
        text0: light,
        text1: soft,
        text2: mix_rgb(mid, soft, 0.35),
        accent: soft,
        accent2: mid,
        btn_primary: mid,
    }
}

pub fn all_themes() -> Vec<StudioTheme> {
    vec![
        StudioTheme {
            id: "kohada-default",
            name: "Kohada Default",
            subtitle: "Midnight studio",
            swatches: [0xf1f5f9, 0x38bdf8, 0x4f46e5, 0x0a0c10],
            bg0: 0x0a0c10,
            bg1: 0x11151e,
            bg2: 0x181d29,
            bg3: 0x22293a,
            bg_sub: 0x0d111a,
            bg_lcd: 0x06080c,
            border: 0x273043,
            border_hi: 0x3b4966,
            text0: 0xf1f5f9,
            text1: 0x94a3b8,
            text2: 0x64748b,
            accent: 0x38bdf8,
            accent2: 0x818cf8,
            btn_primary: 0x0284c7,
        },
        from_swatches("cashmere-sand", "Cashmere Sand", "Warm sand", [0xF6F1E9, 0xDFD1BF, 0x9D8C7A, 0x2F2721]),
        from_swatches("velvet-bordeaux", "Velvet Bordeaux", "Elegant burgundy", [0xF6ECEE, 0xD5A7B1, 0x7E3546, 0x2A0E16]),
        from_swatches("nordic-fjord", "Nordic Fjord", "Cool blue", [0xEDF3F7, 0xA3BED0, 0x3A617E, 0x0F1F2E]),
        from_swatches("smoked-iris", "Smoked Iris", "Smoky lilac", [0xF2EEF6, 0xC8BCD6, 0x6D5B7E, 0x22192B]),
        from_swatches("amber-dusk", "Amber Dusk", "Sunset amber", [0xFAF2E2, 0xE4BE82, 0xA66332, 0x2C170C]),
        from_swatches("champagne-slate", "Champagne Slate", "Champagne & gray", [0xF9F5EB, 0xE2D4B7, 0x8B8780, 0x242321]),
        from_swatches("venetian-clay", "Venetian Clay", "Soft terracotta", [0xF8ECE4, 0xDFB39E, 0xA85848, 0x3B1E1B]),
        from_swatches("silver-noir", "Silver Noir", "Silver & black", [0xF5F5F3, 0xC4C5C1, 0x5A5C60, 0x131416]),
        from_swatches("obsidian-pine", "Obsidian Pine", "Pine green", [0xE8EFEA, 0x8FA89B, 0x1E4D45, 0x0B1F1C]),
        from_swatches("kyoto-matcha", "Kyoto Matcha", "Matcha green", [0xF5F3E8, 0xC9CFAF, 0x68734A, 0x252A18]),
    ]
}

pub fn get_theme(id: &str) -> StudioTheme {
    all_themes()
        .into_iter()
        .find(|t| t.id == id)
        .unwrap_or_else(|| all_themes()[0])
}

pub fn parse_hex_color(hex: &str, fallback: u32) -> u32 {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        u32::from_str_radix(clean, 16).unwrap_or(fallback)
    } else if clean.len() == 3 {
        let chars: Vec<char> = clean.chars().collect();
        let expanded = format!(
            "{}{}{}{}{}{}",
            chars[0], chars[0], chars[1], chars[1], chars[2], chars[2]
        );
        u32::from_str_radix(&expanded, 16).unwrap_or(fallback)
    } else {
        fallback
    }
}

pub fn with_alpha(hex: u32, alpha: u8) -> Rgba {
    rgba((hex << 8) | (alpha as u32))
}

pub fn c(hex: u32) -> Rgba {
    rgb(hex)
}

pub fn chsla(hex: u32, alpha: f32) -> Hsla {
    let mut h: Hsla = rgb(hex).into();
    h.a = alpha.clamp(0.0, 1.0);
    h
}
