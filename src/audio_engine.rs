use crate::models::{now_millis, SongSection};
use crate::theme::get_section_type_meta;
use anyhow::{anyhow, Result};
use rodio::{Decoder, OutputStream, Sink, Source};
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

#[derive(Debug, Clone)]
pub struct AudioAnalysis {
    pub duration: f64,
    pub sample_rate: u32,
    pub peaks: Vec<f32>,
    pub bpm: f64,
    pub sections: Vec<SongSection>,
    pub transients: Vec<f64>,
}

enum AudioCmd {
    Load(PathBuf),
    Play,
    Pause,
    Stop,
    Seek(f64),
    SetVolume(f32),
    SetMuted(bool),
}

struct SharedPlaybackState {
    is_playing: bool,
    position_sec: f64,
    duration_sec: f64,
    volume: f32,
    muted: bool,
    loaded_path: Option<PathBuf>,
    last_anchor: Option<Instant>,
    anchor_pos: f64,
}

#[derive(Clone)]
pub struct AudioPlayer {
    tx: Sender<AudioCmd>,
    state: Arc<Mutex<SharedPlaybackState>>,
}

impl Default for AudioPlayer {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioPlayer {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<AudioCmd>();
        let state = Arc::new(Mutex::new(SharedPlaybackState {
            is_playing: false,
            position_sec: 0.0,
            duration_sec: 0.0,
            volume: 0.85,
            muted: false,
            loaded_path: None,
            last_anchor: None,
            anchor_pos: 0.0,
        }));
        let st_clone = state.clone();

        thread::spawn(move || {
            let Ok((_stream, handle)) = OutputStream::try_default() else {
                return;
            };
            let mut sink: Option<Sink> = None;
            let mut current_path: Option<PathBuf> = None;

            let apply_vol = |s: &Sink, st: &SharedPlaybackState| {
                s.set_volume(if st.muted { 0.0 } else { st.volume });
            };

            let load_into_sink = |path: &Path, start_sec: f64, playing: bool, st: &mut SharedPlaybackState| -> Option<Sink> {
                let file = File::open(path).ok()?;
                let source = Decoder::new(BufReader::new(file)).ok()?;
                let new_sink = Sink::try_new(&handle).ok()?;
                if start_sec > 0.05 {
                    let skipped = source.skip_duration(Duration::from_secs_f64(start_sec));
                    new_sink.append(skipped);
                } else {
                    new_sink.append(source);
                }
                apply_vol(&new_sink, st);
                if playing {
                    new_sink.play();
                    st.is_playing = true;
                    st.anchor_pos = start_sec;
                    st.last_anchor = Some(Instant::now());
                } else {
                    new_sink.pause();
                    st.is_playing = false;
                    st.anchor_pos = start_sec;
                    st.position_sec = start_sec;
                    st.last_anchor = None;
                }
                Some(new_sink)
            };

            while let Ok(cmd) = rx.recv() {
                match cmd {
                    AudioCmd::Load(path) => {
                        if let Some(s) = sink.take() {
                            s.stop();
                        }
                        current_path = Some(path.clone());
                        let mut st = st_clone.lock().unwrap();
                        st.loaded_path = Some(path.clone());
                        st.position_sec = 0.0;
                        st.anchor_pos = 0.0;
                        st.is_playing = false;
                        st.last_anchor = None;
                        sink = load_into_sink(&path, 0.0, false, &mut st);
                    }
                    AudioCmd::Play => {
                        let mut st = st_clone.lock().unwrap();
                        if sink.is_none() {
                            if let Some(ref p) = current_path {
                                let pos = st.position_sec;
                                sink = load_into_sink(p, pos, true, &mut st);
                            }
                        } else if let Some(ref s) = sink {
                            if s.empty() {
                                if let Some(ref p) = current_path {
                                    sink = load_into_sink(p, 0.0, true, &mut st);
                                }
                            } else {
                                s.play();
                                st.is_playing = true;
                                st.anchor_pos = st.position_sec;
                                st.last_anchor = Some(Instant::now());
                            }
                        }
                    }
                    AudioCmd::Pause => {
                        let mut st = st_clone.lock().unwrap();
                        if let Some(anchor) = st.last_anchor.take() {
                            st.position_sec = st.anchor_pos + anchor.elapsed().as_secs_f64();
                        }
                        if let Some(ref s) = sink {
                            s.pause();
                        }
                        st.is_playing = false;
                    }
                    AudioCmd::Stop => {
                        if let Some(s) = sink.take() {
                            s.stop();
                        }
                        let mut st = st_clone.lock().unwrap();
                        st.is_playing = false;
                        st.position_sec = 0.0;
                        st.anchor_pos = 0.0;
                        st.last_anchor = None;
                        if let Some(ref p) = current_path {
                            sink = load_into_sink(p, 0.0, false, &mut st);
                        }
                    }
                    AudioCmd::Seek(target_sec) => {
                        let mut st = st_clone.lock().unwrap();
                        let was_playing = st.is_playing;
                        let clamped = target_sec.max(0.0);
                        st.position_sec = clamped;
                        st.anchor_pos = clamped;
                        if let Some(s) = sink.take() {
                            s.stop();
                        }
                        if let Some(ref p) = current_path {
                            sink = load_into_sink(p, clamped, was_playing, &mut st);
                        }
                    }
                    AudioCmd::SetVolume(v) => {
                        let mut st = st_clone.lock().unwrap();
                        st.volume = v.clamp(0.0, 1.0);
                        if let Some(ref s) = sink {
                            apply_vol(s, &st);
                        }
                    }
                    AudioCmd::SetMuted(m) => {
                        let mut st = st_clone.lock().unwrap();
                        st.muted = m;
                        if let Some(ref s) = sink {
                            apply_vol(s, &st);
                        }
                    }
                }
            }
        });

        Self { tx, state }
    }

    pub fn load(&self, path: impl AsRef<Path>, duration_sec: f64) {
        {
            let mut st = self.state.lock().unwrap();
            st.duration_sec = duration_sec;
        }
        let _ = self.tx.send(AudioCmd::Load(path.as_ref().to_path_buf()));
    }

    pub fn play(&self) {
        let _ = self.tx.send(AudioCmd::Play);
    }

    pub fn pause(&self) {
        let _ = self.tx.send(AudioCmd::Pause);
    }

    pub fn stop(&self) {
        let _ = self.tx.send(AudioCmd::Stop);
    }

    pub fn seek(&self, sec: f64) {
        let _ = self.tx.send(AudioCmd::Seek(sec));
    }

    pub fn set_volume(&self, vol: f32) {
        let _ = self.tx.send(AudioCmd::SetVolume(vol));
    }

    pub fn set_muted(&self, muted: bool) {
        let _ = self.tx.send(AudioCmd::SetMuted(muted));
    }

    pub fn is_playing(&self) -> bool {
        self.state.lock().unwrap().is_playing
    }

    pub fn volume(&self) -> f32 {
        self.state.lock().unwrap().volume
    }

    pub fn is_muted(&self) -> bool {
        self.state.lock().unwrap().muted
    }

    pub fn current_time(&self) -> f64 {
        let st = self.state.lock().unwrap();
        if st.is_playing {
            if let Some(anchor) = st.last_anchor {
                let t = st.anchor_pos + anchor.elapsed().as_secs_f64();
                return if st.duration_sec > 0.0 {
                    t.min(st.duration_sec)
                } else {
                    t
                };
            }
        }
        st.position_sec
    }
}

/// Decodes an audio file with Symphonia and extracts waveform peaks, BPM, sections, and transients.
pub fn analyze_audio_file(path: &Path, peak_bins: usize) -> Result<AudioAnalysis> {
    let file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe().format(
        &hint,
        mss,
        &FormatOptions::default(),
        &MetadataOptions::default(),
    )?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| anyhow!("No default audio track found"))?;
    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(44100);
    let mut decoder = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;

    let mut mono: Vec<f32> = Vec::new();
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(_)) => break,
            Err(SymphoniaError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let ch_count = spec.channels.count().max(1);
                let buf = sample_buf.get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
                if buf.capacity() < decoded.capacity() * ch_count {
                    *buf = SampleBuffer::new(decoded.capacity() as u64, spec);
                }
                buf.copy_interleaved_ref(decoded);
                let samples = buf.samples();
                if ch_count == 1 {
                    mono.extend_from_slice(samples);
                } else {
                    let inv = 1.0 / (ch_count as f32);
                    for frame in samples.chunks_exact(ch_count) {
                        let sum: f32 = frame.iter().sum();
                        mono.push(sum * inv);
                    }
                }
            }
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        }
    }

    if mono.is_empty() {
        return Err(anyhow!("Audio file decoded to 0 samples"));
    }

    let duration = (mono.len() as f64) / (sample_rate as f64);
    let peaks = compute_peaks(&mono, peak_bins.max(64));
    let bpm = estimate_bpm(&mono, sample_rate);
    let sections = detect_sections(&mono, sample_rate, duration, bpm);
    let transients = detect_transients(&mono, sample_rate);

    Ok(AudioAnalysis {
        duration,
        sample_rate,
        peaks,
        bpm,
        sections,
        transients,
    })
}

fn compute_peaks(mono: &[f32], bins: usize) -> Vec<f32> {
    let step = (mono.len() / bins).max(1);
    let mut peaks = vec![0.0f32; bins];
    let mut max_p = 0.001f32;
    for b in 0..bins {
        let start = b * step;
        let end = (start + step).min(mono.len());
        let mut m = 0.0f32;
        let mut i = start;
        while i < end {
            let a = mono[i].abs();
            if a > m {
                m = a;
            }
            i += 2;
        }
        peaks[b] = m;
        if m > max_p {
            max_p = m;
        }
    }
    let inv = 1.0 / max_p;
    for p in &mut peaks {
        *p *= inv;
    }
    peaks
}

fn estimate_bpm(mono: &[f32], sample_rate: u32) -> f64 {
    let hop = ((sample_rate as f64) * 0.01).round() as usize;
    let hop = hop.max(128);
    let frames = mono.len() / hop;
    if frames < 200 {
        return 128.0;
    }

    let mut energies = vec![0.0f32; frames];
    for f in 0..frames {
        let s = f * hop;
        let e = (s + hop).min(mono.len());
        let mut sum = 0.0f32;
        for &v in &mono[s..e] {
            sum += v * v;
        }
        energies[f] = (sum / ((e - s) as f32)).sqrt();
    }

    let mut onset = vec![0.0f32; frames];
    for f in 1..frames {
        onset[f] = (energies[f] - energies[f - 1]).max(0.0);
    }

    let frame_rate = (sample_rate as f64) / (hop as f64);
    let min_lag = ((60.0 / 175.0) * frame_rate).round() as usize;
    let max_lag = ((60.0 / 75.0) * frame_rate).round() as usize;
    let max_lag = max_lag.min(frames / 2);

    let mut best_lag = min_lag.max(1);
    let mut best_corr = -1.0f64;
    for lag in min_lag.max(1)..=max_lag {
        let mut corr = 0.0f64;
        for i in 0..(frames - lag) {
            corr += (onset[i] as f64) * (onset[i + lag] as f64);
        }
        if corr > best_corr {
            best_corr = corr;
            best_lag = lag;
        }
    }

    let mut bpm = 60.0 * frame_rate / (best_lag as f64);
    while bpm < 85.0 {
        bpm *= 2.0;
    }
    while bpm > 175.0 {
        bpm /= 2.0;
    }
    bpm.round()
}

fn detect_sections(mono: &[f32], sample_rate: u32, duration: f64, bpm: f64) -> Vec<SongSection> {
    let bar_sec = (60.0 / bpm.clamp(60.0, 220.0)) * 4.0;
    let phrase_sec = (bar_sec * 4.0).clamp(6.0, 20.0);
    let count = ((duration / phrase_sec).ceil() as usize).max(1);
    let ts = now_millis();

    let mut rms_list = Vec::with_capacity(count);
    let mut max_rms = 0.001f32;
    for i in 0..count {
        let start = (i as f64) * phrase_sec;
        let end = ((i + 1) as f64 * phrase_sec).min(duration);
        let s_idx = (start * sample_rate as f64) as usize;
        let e_idx = ((end * sample_rate as f64) as usize).min(mono.len());
        let mut sum = 0.0f64;
        let len = e_idx.saturating_sub(s_idx).max(1);
        for &v in &mono[s_idx.min(mono.len())..e_idx] {
            sum += (v as f64) * (v as f64);
        }
        let rms = (sum / (len as f64)).sqrt() as f32;
        if rms > max_rms {
            max_rms = rms;
        }
        rms_list.push(rms);
    }

    let mut sections = Vec::with_capacity(count);
    let mut chorus_n = 0usize;
    let mut verse_n = 0usize;

    for i in 0..count {
        let start = ((i as f64) * phrase_sec * 100.0).round() / 100.0;
        let end = (((i + 1) as f64 * phrase_sec).min(duration) * 100.0).round() / 100.0;
        let norm = rms_list[i] / max_rms;

        let (name, role) = if i == 0 {
            ("Intro".to_string(), "intro")
        } else if i + 1 == count {
            ("Outro".to_string(), "outro")
        } else if norm >= 0.78 {
            chorus_n += 1;
            (format!("Chorus {}", chorus_n), "chorus")
        } else if norm >= 0.60 {
            ("Pre-Chorus".to_string(), "pre-chorus")
        } else if norm < 0.35 {
            ("Quiet Bridge".to_string(), "bridge")
        } else {
            verse_n += 1;
            (format!("Verse {}", verse_n), "heavy-verse")
        };

        let meta = get_section_type_meta(role);
        sections.push(SongSection {
            id: format!("sec_{}_{}", i, ts),
            name,
            role: Some(meta.id.to_string()),
            start,
            end,
            color: meta.color.to_string(),
            energy: Some(meta.energy),
            feel: Some(meta.feel.to_string()),
            transition: Some(meta.transition.to_string()),
            master_pct: Some(meta.master_pct),
            color_index: None,
            notes: Some(String::new()),
        });
    }
    sections
}

fn detect_transients(mono: &[f32], sample_rate: u32) -> Vec<f64> {
    let win = ((sample_rate as f64) * 0.05).round() as usize;
    let win = win.max(256);
    let frames = mono.len() / win;
    if frames < 10 {
        return Vec::new();
    }
    let mut env = vec![0.0f32; frames];
    for f in 0..frames {
        let s = f * win;
        let e = (s + win).min(mono.len());
        let mut sum = 0.0f32;
        for &v in &mono[s..e] {
            sum += v * v;
        }
        env[f] = (sum / ((e - s) as f32)).sqrt();
    }
    let avg: f32 = env.iter().sum::<f32>() / (frames as f32);
    let thresh = avg * 1.65;
    let mut out = Vec::new();
    let mut last_t = -1.0f64;
    for f in 1..frames {
        if env[f] > thresh && env[f] > env[f - 1] * 1.45 {
            let t = (f * win) as f64 / (sample_rate as f64);
            if t - last_t >= 0.35 {
                out.push((t * 100.0).round() / 100.0);
                last_t = t;
            }
        }
    }
    out
}
