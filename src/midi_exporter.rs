use crate::importers::sort_show_events;
use crate::models::{MidiMap, Show};

fn write_var_len(mut value: u32) -> Vec<u8> {
    let mut bytes = vec![(value & 0x7f) as u8];
    value >>= 7;
    while value > 0 {
        bytes.insert(0, ((value & 0x7f) | 0x80) as u8);
        value >>= 7;
    }
    bytes
}

struct RawMidiEvt {
    tick: u32,
    order: u32,
    bytes: Vec<u8>,
}

/// Generates a Standard MIDI File (.mid, Format 0) matching Kohada LX's MIDI map.
pub fn build_midi_file_bytes(show: &Show, midi_map: &MidiMap) -> Vec<u8> {
    let ppq: u16 = 480;
    let bpm = show.bpm.clamp(40.0, 300.0);
    let sec_to_tick = |sec: f64| -> u32 { ((sec.max(0.0) * bpm * (ppq as f64)) / 60.0).round() as u32 };
    let ch = midi_map.channel & 0x0f;

    let mut events: Vec<RawMidiEvt> = Vec::new();

    // Track name
    let name_bytes = show.title.as_bytes();
    let mut name_evt = vec![0xff, 0x03];
    name_evt.extend(write_var_len(name_bytes.len() as u32));
    name_evt.extend_from_slice(name_bytes);
    events.push(RawMidiEvt { tick: 0, order: 0, bytes: name_evt });

    // Tempo meta event
    let mpqn = (60_000_000.0 / bpm).round() as u32;
    events.push(RawMidiEvt {
        tick: 0,
        order: 1,
        bytes: vec![
            0xff,
            0x51,
            0x03,
            ((mpqn >> 16) & 0xff) as u8,
            ((mpqn >> 8) & 0xff) as u8,
            (mpqn & 0xff) as u8,
        ],
    });

    // Section markers
    for sec in &show.sections {
        let lbl = sec.name.as_bytes();
        let mut bytes = vec![0xff, 0x06];
        bytes.extend(write_var_len(lbl.len() as u32));
        bytes.extend_from_slice(lbl);
        events.push(RawMidiEvt {
            tick: sec_to_tick(sec.start),
            order: 2,
            bytes,
        });
    }

    let sorted = sort_show_events(&show.events);
    let mut current_page: usize = 0;
    let mut active_fx_fade: usize = 3;
    let mut current_sent_fade: usize = 3;

    let push_pulse = |events: &mut Vec<RawMidiEvt>, tick: u32, note: u8, dur_ticks: u32, order: u32| {
        let n = note & 0x7f;
        events.push(RawMidiEvt { tick, order, bytes: vec![0x90 | ch, n, 127] });
        events.push(RawMidiEvt {
            tick: tick.saturating_add(dur_ticks),
            order: order + 1,
            bytes: vec![0x80 | ch, n, 0],
        });
    };

    let ensure_page_ticks = |events: &mut Vec<RawMidiEvt>, current_page: &mut usize, tick: u32, target: usize| {
        if target == *current_page {
            return;
        }
        let note = if target > *current_page {
            midi_map.page_next
        } else {
            midi_map.page_prev
        };
        let steps = target.abs_diff(*current_page);
        for i in 0..steps {
            let sw_tick = tick.saturating_sub(((steps - i) * 20) as u32);
            push_pulse(events, sw_tick, note, 10, 6);
        }
        *current_page = target;
    };

    let ensure_fade_ticks = |events: &mut Vec<RawMidiEvt>, current_sent_fade: &mut usize, tick: u32, target: usize| {
        let f = target.min(3);
        if f == *current_sent_fade {
            return;
        }
        let pre_tick = tick.saturating_sub(20);
        let note = midi_map.fades.get(f).copied().unwrap_or(75);
        push_pulse(events, pre_tick, note, 15, 8);
        *current_sent_fade = f;
    };

    for (i, evt) in sorted.iter().enumerate() {
        let tick = sec_to_tick(evt.time);
        match evt.kind.as_str() {
            "cue" => {
                ensure_page_ticks(&mut events, &mut current_page, tick, evt.page.unwrap_or(0));
                let desired_fade = evt.fade_override.unwrap_or(active_fx_fade);
                ensure_fade_ticks(&mut events, &mut current_sent_fade, tick, desired_fade);
                let slot = evt.slot.unwrap_or(0).min(31);
                let note = midi_map.tiles.get(slot).copied().unwrap_or(slot as u8);
                push_pulse(&mut events, tick, note, 30, 10);
            }
            "hit" => {
                ensure_page_ticks(&mut events, &mut current_page, tick, evt.page.unwrap_or(0));
                let dur = sec_to_tick(evt.duration.max(0.1)).max(40);
                let idx = evt.hit_index.unwrap_or(0).min(7);
                let note = midi_map.hits.get(idx).copied().unwrap_or(32 + idx as u8);
                push_pulse(&mut events, tick, note, dur, 10);
            }
            "accent" => {
                let idx = evt.accent_index.unwrap_or(0).min(2);
                let dur = if idx == 2 {
                    sec_to_tick(evt.duration.max(0.1)).max(40)
                } else {
                    30
                };
                let note = midi_map.accents.get(idx).copied().unwrap_or(48 + idx as u8);
                push_pulse(&mut events, tick, note, dur, 10);
            }
            "color" => {
                let idx = evt.color_index.unwrap_or(11).min(11);
                let note = midi_map.colors.get(idx).copied().unwrap_or(60 + idx as u8);
                push_pulse(&mut events, tick, note, 30, 8);
            }
            "fade" => {
                let idx = evt.fade_index.unwrap_or(3).min(3);
                active_fx_fade = idx;
                let co_timed = sorted[i + 1..]
                    .iter()
                    .find(|x| x.kind == "cue")
                    .map(|c| (c.time - evt.time).abs() <= 0.025)
                    .unwrap_or(false);
                let fade_tick = if co_timed { tick.saturating_sub(20) } else { tick };
                let note = midi_map.fades.get(idx).copied().unwrap_or(72 + idx as u8);
                push_pulse(&mut events, fade_tick, note, 20, 8);
                current_sent_fade = idx;
            }
            "speed" => {
                let idx = evt.speed_index.unwrap_or(1).min(2);
                let note = midi_map.speeds.get(idx).copied().unwrap_or(76 + idx as u8);
                push_pulse(&mut events, tick, note, 30, 8);
            }
            "bpm" => {
                let target_bpm = evt.bpm.unwrap_or(bpm).clamp(40.0, 300.0);
                let tap_count = evt.taps.unwrap_or(4).clamp(3, 8);
                let interval = 60.0 / target_bpm;
                for t_idx in 0..tap_count {
                    let tap_tick = sec_to_tick(evt.time + (t_idx as f64) * interval);
                    push_pulse(&mut events, tap_tick, midi_map.tap, 20, 10);
                }
            }
            "mute" => {
                let idx = evt.mute_index.unwrap_or(0).min(3);
                let note = midi_map.mutes.get(idx).copied().unwrap_or(52 + idx as u8);
                push_pulse(&mut events, tick, note, 30, 10);
            }
            "master" => {
                let pct = evt.master_value.unwrap_or(100).min(100);
                let val = ((pct as f32 / 100.0) * 127.0).round() as u8;
                events.push(RawMidiEvt {
                    tick,
                    order: 9,
                    bytes: vec![0xb0 | ch, midi_map.master_cc & 0x7f, val & 0x7f],
                });
            }
            "release" => {
                active_fx_fade = 3;
                current_sent_fade = 3;
                push_pulse(&mut events, tick, midi_map.release_all, 30, 7);
            }
            _ => {}
        }
    }

    events.sort_by_key(|e| (e.tick, e.order));

    let mut track_data = Vec::new();
    let mut last_tick = 0u32;
    for e in events {
        let delta = e.tick.saturating_sub(last_tick);
        last_tick = e.tick;
        track_data.extend(write_var_len(delta));
        track_data.extend(e.bytes);
    }
    track_data.extend_from_slice(&[0x00, 0xff, 0x2f, 0x00]);

    let mut out = Vec::with_capacity(14 + 8 + track_data.len());
    out.extend_from_slice(b"MThd");
    out.extend_from_slice(&6u32.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes()); // Format 0
    out.extend_from_slice(&1u16.to_be_bytes()); // 1 track
    out.extend_from_slice(&ppq.to_be_bytes());

    out.extend_from_slice(b"MTrk");
    out.extend_from_slice(&(track_data.len() as u32).to_be_bytes());
    out.extend_from_slice(&track_data);
    out
}
