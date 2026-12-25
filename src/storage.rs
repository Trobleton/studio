use crate::models::{now_millis, AppConfig, Setlist, Show};
use anyhow::Result;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_KOHADA_ASSET: &str = r"D:\VRChat Projects\Unity\2027 Home\Assets\KHDakaKohada\KohadaLX\Core\Presets\KohadaLX_PresetShow.asset";

#[derive(Clone)]
pub struct Storage {
    pub data_root: PathBuf,
    pub shows_dir: PathBuf,
    pub setlists_dir: PathBuf,
    pub sections_dir: PathBuf,
    pub config_path: PathBuf,
}

impl Storage {
    pub fn discover() -> Self {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        let data_root = if cwd.join("config.json").exists() || cwd.join("shows").exists() {
            cwd
        } else {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or(cwd)
        };
        let s = Self {
            shows_dir: data_root.join("shows"),
            setlists_dir: data_root.join("setlists"),
            sections_dir: data_root.join("sections"),
            config_path: data_root.join("config.json"),
            data_root,
        };
        s.ensure_dirs();
        s
    }

    pub fn ensure_dirs(&self) {
        for dir in [&self.data_root, &self.shows_dir, &self.setlists_dir, &self.sections_dir] {
            let _ = fs::create_dir_all(dir);
        }
    }

    pub fn load_config(&self) -> AppConfig {
        fs::read_to_string(&self.config_path)
            .ok()
            .and_then(|txt| serde_json::from_str::<AppConfig>(&txt).ok())
            .unwrap_or_default()
    }

    pub fn save_config(&self, cfg: &AppConfig) -> Result<()> {
        self.ensure_dirs();
        let json = serde_json::to_string_pretty(cfg)?;
        fs::write(&self.config_path, json)?;
        Ok(())
    }

    pub fn list_shows(&self) -> Vec<Show> {
        self.ensure_dirs();
        let mut shows = Vec::new();
        let Ok(entries) = fs::read_dir(&self.shows_dir) else {
            return shows;
        };
        for ent in entries.flatten() {
            let p = ent.path();
            if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                if name.ends_with(".kshow.json") {
                    if let Ok(txt) = fs::read_to_string(&p) {
                        if let Ok(show) = serde_json::from_str::<Show>(&txt) {
                            shows.push(show.normalize());
                        }
                    }
                }
            }
        }
        shows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        shows
    }

    pub fn save_show(&self, show: &mut Show) -> Result<()> {
        self.ensure_dirs();
        show.updated_at = now_millis();
        show.sync_top_level_from_active();
        let safe_id: String = show
            .id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let path = self.shows_dir.join(format!("{}.kshow.json", safe_id));
        let json = serde_json::to_string_pretty(show)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn delete_show(&self, show_id: &str) -> Result<()> {
        let safe_id: String = show_id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let path = self.shows_dir.join(format!("{}.kshow.json", safe_id));
        if path.exists() {
            fs::remove_file(path)?;
        }
        Ok(())
    }

    pub fn list_setlists(&self) -> Vec<Setlist> {
        self.ensure_dirs();
        let mut list = Vec::new();
        let Ok(entries) = fs::read_dir(&self.setlists_dir) else {
            return list;
        };
        for ent in entries.flatten() {
            let p = ent.path();
            if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                if name.ends_with(".ksetlist.json") {
                    if let Ok(txt) = fs::read_to_string(&p) {
                        if let Ok(sl) = serde_json::from_str::<Setlist>(&txt) {
                            list.push(sl);
                        }
                    }
                }
            }
        }
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        list
    }

    pub fn save_setlist(&self, sl: &mut Setlist) -> Result<()> {
        self.ensure_dirs();
        sl.updated_at = now_millis();
        let safe_id: String = sl
            .id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let path = self.setlists_dir.join(format!("{}.ksetlist.json", safe_id));
        let json = serde_json::to_string_pretty(sl)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn delete_setlist(&self, id: &str) -> Result<()> {
        let safe_id: String = id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let path = self.setlists_dir.join(format!("{}.ksetlist.json", safe_id));
        if path.exists() {
            fs::remove_file(path)?;
        }
        Ok(())
    }
}

pub fn pick_audio_file() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Import Song Audio")
        .add_filter("Audio Files", &["mp3", "wav", "ogg", "flac", "m4a", "aac"])
        .pick_file()
}

pub fn pick_sections_file() -> Option<(PathBuf, String)> {
    let p = rfd::FileDialog::new()
        .set_title("Import External Song Sections (.json, .txt, .csv)")
        .add_filter("Section Files", &["json", "txt", "csv"])
        .pick_file()?;
    let txt = fs::read_to_string(&p).ok()?;
    Some((p, txt))
}

pub fn pick_show_plan_file() -> Option<(PathBuf, String)> {
    let p = rfd::FileDialog::new()
        .set_title("Import Kohada Show Plan (.kplan.json / .kshow.json)")
        .add_filter("Kohada Show / Plan", &["json", "kplan", "kshow"])
        .pick_file()?;
    let txt = fs::read_to_string(&p).ok()?;
    Some((p, txt))
}

pub fn pick_kohada_asset_file() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Select Unity KohadaShow .asset")
        .add_filter("Unity Asset", &["asset"])
        .pick_file()
}

pub fn pick_kohada_atlas_file() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Select CueDiagramAtlas.png")
        .add_filter("PNG Atlas", &["png"])
        .pick_file()
}

pub fn save_kshow_dialog(show: &Show) -> Result<Option<PathBuf>> {
    let default_name = format!(
        "{}.kshow.json",
        show.title.replace(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-', "_")
    );
    let Some(p) = rfd::FileDialog::new()
        .set_title("Export Kohada Show (.kshow.json)")
        .set_file_name(&default_name)
        .add_filter("Kohada Show", &["json"])
        .save_file()
    else {
        return Ok(None);
    };
    let json = serde_json::to_string_pretty(show)?;
    fs::write(&p, json)?;
    Ok(Some(p))
}

pub fn save_midi_dialog(default_title: &str, bytes: &[u8]) -> Result<Option<PathBuf>> {
    let default_name = format!(
        "{}.mid",
        default_title.replace(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-', "_")
    );
    let Some(p) = rfd::FileDialog::new()
        .set_title("Export Standard MIDI File (.mid)")
        .set_file_name(&default_name)
        .add_filter("Standard MIDI File", &["mid"])
        .save_file()
    else {
        return Ok(None);
    };
    fs::write(&p, bytes)?;
    Ok(Some(p))
}

pub fn default_asset_path_if_exists(cfg: &AppConfig) -> Option<PathBuf> {
    if let Some(ref p) = cfg.kohada_asset_path {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    let def = Path::new(DEFAULT_KOHADA_ASSET);
    if def.exists() {
        return Some(def.to_path_buf());
    }
    None
}
