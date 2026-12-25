use super::{fmt_time, fmt_time_ms, StudioApp};
use crate::models::{default_tracks, ShowEvent};
use crate::theme::{c, parse_hex_color, with_alpha, FADE_PRESETS, StudioTheme};
use gpui::*;

pub fn render_timeline(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let duration = app.show.duration.max(60.0);
    let px_per_sec = app.px_per_sec;
    let total_width = (duration * (px_per_sec as f64)).max(900.0) as f32;
    let playhead_x = (app.current_time * (px_per_sec as f64)) as f32;
    let transitions = app.cue_transitions();
    let report = app.validation_report();
    let tracks = app.show.tracks.clone().unwrap_or_else(default_tracks);

    // ---- Top Transport & Toolbar ----
    let transport = div()
        .h(px(48.0))
        .w_full()
        .flex_shrink_0()
        .px_3()
        .bg(c(t.bg_sub))
        .border_b_1()
        .border_color(c(t.border))
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    div()
                        .id("tl-play")
                        .px_3()
                        .py_1()
                        .rounded_sm()
                        .bg(rgb(if app.is_playing { 0xef4444 } else { 0x10b981 }))
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xffffff))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| a.toggle_play_pause(cx)))
                        .child(if app.is_playing { "Pause" } else { "Play" }),
                )
                .child(
                    div()
                        .id("tl-stop")
                        .px_2p5()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg2))
                        .border_1()
                        .border_color(c(t.border))
                        .text_xs()
                        .text_color(c(t.text0))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| a.stop_playback(cx)))
                        .child("Stop"),
                )
                // LCD Timecode
                .child(
                    div()
                        .px_2p5()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg_lcd))
                        .border_1()
                        .border_color(c(t.border))
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(c(t.accent))
                        .child(format!("{} / {}", fmt_time_ms(app.current_time), fmt_time(app.show.duration))),
                )
                // BPM stepper
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg2))
                        .border_1()
                        .border_color(c(t.border))
                        .child(
                            div()
                                .id("bpm-dec")
                                .px_1()
                                .text_xs()
                                .cursor_pointer()
                                .text_color(c(t.text1))
                                .on_click(cx.listener(|a, _, _, cx| {
                                    a.show.bpm = (a.show.bpm - 1.0).max(40.0);
                                    a.commit_events_to_active_item();
                                    cx.notify();
                                }))
                                .child("-"),
                        )
                        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(format!("{:.0} BPM", app.show.bpm)))
                        .child(
                            div()
                                .id("bpm-inc")
                                .px_1()
                                .text_xs()
                                .cursor_pointer()
                                .text_color(c(t.text1))
                                .on_click(cx.listener(|a, _, _, cx| {
                                    a.show.bpm = (a.show.bpm + 1.0).min(300.0);
                                    a.commit_events_to_active_item();
                                    cx.notify();
                                }))
                                .child("+"),
                        ),
                )
                // Grid snap cycle
                .child(
                    div()
                        .id("tl-snap")
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg2))
                        .border_1()
                        .border_color(c(t.border))
                        .text_xs()
                        .text_color(c(t.text1))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| {
                            a.snap_beats = match a.snap_beats {
                                x if x >= 3.5 => 0.0,
                                x if x >= 0.9 => 4.0,
                                x if x >= 0.4 => 1.0,
                                x if x > 0.0 => 0.5,
                                _ => 0.25,
                            };
                            cx.notify();
                        }))
                        .child(match app.snap_beats {
                            x if x >= 3.5 => "Snap: 1 Bar",
                            x if x >= 0.9 => "Snap: 1 Beat",
                            x if x >= 0.4 => "Snap: 1/2 Bt",
                            x if x > 0.0 => "Snap: 1/4 Bt",
                            _ => "Snap: Free",
                        }),
                )
                // Zoom
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .child(tb_btn("zoom-out", "-", t, cx.listener(|a, _, _, cx| {
                            a.px_per_sec = (a.px_per_sec * 0.78).max(4.0);
                            cx.notify();
                        })))
                        .child(tb_btn("zoom-in", "+", t, cx.listener(|a, _, _, cx| {
                            a.px_per_sec = (a.px_per_sec * 1.28).min(80.0);
                            cx.notify();
                        }))),
                ),
        )
        // Right tools
        .child(
            div()
                .flex()
                .items_center()
                .gap_1p5()
                .child(tb_btn("tl-mute", if app.audio.is_muted() { "Muted" } else { "Audio On" }, t, cx.listener(|a, _, _, cx| {
                    let m = !a.audio.is_muted();
                    a.audio.set_muted(m);
                    cx.notify();
                })))
                .child(tb_btn("tl-sections", "Sections", t, cx.listener(|a, _, _, cx| a.import_sections_dialog(cx))))
                .child(tb_btn("tl-plan", "Import Plan", t, cx.listener(|a, _, _, cx| a.import_show_plan_dialog(cx))))
                .child(tb_btn("tl-auto", "Auto-Plan", t, cx.listener(|a, _, _, cx| a.auto_plan_show(cx))))
                .child(tb_btn("tl-cuesheet", "Cue Sheet", t, cx.listener(|a, _, _, cx| {
                    a.show_cue_sheet_modal = true;
                    cx.notify();
                })))
                .child(
                    div()
                        .id("tl-preflight")
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .bg(with_alpha(if report.errors > 0 { 0xef4444 } else if report.warnings > 0 { 0xf59e0b } else { 0x10b981 }, 0x26))
                        .border_1()
                        .border_color(rgb(if report.errors > 0 { 0xef4444 } else if report.warnings > 0 { 0xf59e0b } else { 0x10b981 }))
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(if report.errors > 0 { 0xfca5a5 } else if report.warnings > 0 { 0xfcd34d } else { 0x6ee7b7 }))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| {
                            a.show_preflight_modal = true;
                            cx.notify();
                        }))
                        .child(if report.ok {
                            "Preflight OK".to_string()
                        } else {
                            format!("Preflight ({}E/{}W)", report.errors, report.warnings)
                        }),
                ),
        );

    // ---- Section Ribbon ----
    let mut section_ribbon = div()
        .relative()
        .h(px(28.0))
        .w(px(total_width))
        .bg(c(t.bg1))
        .border_b_1()
        .border_color(c(t.border));

    for (idx, sec) in app.show.sections.iter().enumerate() {
        let left = (sec.start * px_per_sec as f64) as f32;
        let width = ((sec.end - sec.start).max(0.5) * px_per_sec as f64).max(24.0) as f32;
        let hex = parse_hex_color(&sec.color, 0x6366f1);
        let start_t = sec.start;
        section_ribbon = section_ribbon.child(
            div()
                .id(SharedString::from(format!("sec-blk-{}", idx)))
                .absolute()
                .top_0()
                .bottom_0()
                .left(px(left))
                .w(px(width - 1.0))
                .bg(with_alpha(hex, 0x35))
                .border_l_2()
                .border_color(rgb(hex))
                .px_1p5()
                .flex()
                .items_center()
                .overflow_hidden()
                .cursor_pointer()
                .on_click(cx.listener(move |a, _, _, cx| a.seek_to(start_t, cx)))
                .child(div().text_size(px(10.5)).font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(sec.name.clone())),
        );
    }

    // ---- Waveform Bar (clickable to seek) ----
    let mut wave_bars = div()
        .relative()
        .h(px(58.0))
        .w(px(total_width))
        .bg(c(t.bg_lcd))
        .border_b_1()
        .border_color(c(t.border))
        .flex()
        .items_center();

    if app.peaks.is_empty() {
        wave_bars = wave_bars.child(
            div()
                .px_4()
                .text_xs()
                .text_color(c(t.text2))
                .child("No audio waveform loaded — click + Audio in the top bar to import a song."),
        );
    } else {
        let count = app.peaks.len();
        let bar_w = (total_width / (count as f32)).max(2.0);
        for (i, &amp) in app.peaks.iter().enumerate() {
            let h = (amp * 48.0).max(3.0);
            let frac = (i as f64) / (count as f64);
            let target_sec = frac * duration;
            let past = target_sec <= app.current_time;
            wave_bars = wave_bars.child(
                div()
                    .id(SharedString::from(format!("wf-{}", i)))
                    .w(px(bar_w))
                    .h_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(move |a, _, _, cx| a.seek_to(target_sec, cx)))
                    .child(
                        div()
                            .w(px((bar_w - 1.0).max(1.0)))
                            .h(px(h))
                            .rounded_sm()
                            .bg(if past { c(t.accent) } else { with_alpha(t.accent, 0x55) }),
                    ),
            );
        }
    }

    // ---- Track Rows ----
    let mut track_headers = div().w(px(148.0)).flex_shrink_0().flex().flex_col().bg(c(t.bg1)).border_r_1().border_color(c(t.border));
    // Spacer for section ribbon + waveform
    track_headers = track_headers
        .child(div().h(px(28.0)).px_2().flex().items_center().border_b_1().border_color(c(t.border)).text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("SECTIONS"))
        .child(div().h(px(58.0)).px_2().flex().items_center().border_b_1().border_color(c(t.border)).text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("WAVEFORM"));

    let mut lanes_col = div().relative().w(px(total_width)).flex().flex_col();
    lanes_col = lanes_col.child(section_ribbon).child(wave_bars);

    for track in &tracks {
        let lane_hex = parse_hex_color(&track.color, 0x38bdf8);
        let lane_events: Vec<&ShowEvent> = app
            .show
            .events
            .iter()
            .filter(|e| e.lane == track.id)
            .collect();
        let row_h = if track.id == "cues" { 68.0 } else { 52.0 };

        track_headers = track_headers.child(
            div()
                .h(px(row_h))
                .px_2p5()
                .border_b_1()
                .border_color(c(t.border))
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1p5()
                        .child(div().w(px(4.0)).h(px(22.0)).rounded_sm().bg(rgb(lane_hex)))
                        .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(track.name.clone())),
                )
                .child(div().text_size(px(10.0)).text_color(c(t.text2)).child(format!("{}", lane_events.len()))),
        );

        let mut lane_el = div()
            .relative()
            .h(px(row_h))
            .w(px(total_width))
            .bg(c(t.bg0))
            .border_b_1()
            .border_color(c(t.border));

        for (idx, ev) in lane_events.iter().enumerate() {
            let left = (ev.time * px_per_sec as f64) as f32;
            let width = if track.id == "cues" {
                if let Some(next) = lane_events.get(idx + 1) {
                    (((next.time - ev.time) * px_per_sec as f64) as f32 - 2.0).max(24.0)
                } else {
                    (((duration - ev.time).max(ev.duration) * px_per_sec as f64) as f32).max(48.0)
                }
            } else {
                ((ev.duration.max(0.5) * px_per_sec as f64) as f32).max(32.0)
            };

            let ev_hex = parse_hex_color(&ev.color, lane_hex);
            let is_sel = app.selected_event_id.as_deref() == Some(ev.id.as_str());
            let ev_id = ev.id.clone();
            let tr_badge = transitions
                .get(&ev.id)
                .and_then(|tr| tr.override_label)
                .map(|l| format!(" [{}]", l))
                .unwrap_or_default();

            lane_el = lane_el.child(
                div()
                    .id(SharedString::from(format!("ev-{}-{}", track.id, idx)))
                    .absolute()
                    .top(px(5.0))
                    .bottom(px(5.0))
                    .left(px(left))
                    .w(px(width))
                    .px_1p5()
                    .rounded_sm()
                    .bg(with_alpha(ev_hex, if is_sel { 0x66 } else { 0x36 }))
                    .border_1()
                    .border_color(if is_sel { rgb(0xffffff) } else { rgb(ev_hex) })
                    .overflow_hidden()
                    .flex()
                    .flex_col()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(move |a, _, _, cx| {
                        a.selected_event_id = Some(ev_id.clone());
                        cx.notify();
                    }))
                    .child(
                        div()
                            .text_size(px(10.5))
                            .font_weight(FontWeight::BOLD)
                            .text_color(c(t.text0))
                            .child(format!("{}{}", ev.label, tr_badge)),
                    )
                    .child(
                        div()
                            .text_size(px(9.0))
                            .text_color(c(t.text1))
                            .child(fmt_time_ms(ev.time)),
                    ),
            );
        }

        lanes_col = lanes_col.child(lane_el);
    }

    // Playhead cursor overlay across all lanes
    lanes_col = lanes_col.child(
        div()
            .absolute()
            .top_0()
            .bottom_0()
            .left(px(playhead_x))
            .w(px(2.0))
            .bg(rgb(0xf43f5e)),
    );

    // ---- Bottom Selected Event Inspector ----
    let inspector = render_event_inspector(app, cx);

    div()
        .size_full()
        .flex()
        .flex_col()
        .child(transport)
        .child(
            div()
                .flex_1()
                .min_h_0()
                .flex()
                .flex_row()
                .overflow_hidden()
                .child(track_headers)
                .child(div().id("tl-lanes-scroll").flex_1().min_w_0().overflow_x_scroll().overflow_y_scroll().child(lanes_col)),
        )
        .child(inspector)
}

fn render_event_inspector(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let selected = app
        .selected_event_id
        .as_ref()
        .and_then(|id| app.show.events.iter().find(|e| &e.id == id))
        .cloned();

    let mut bar = div()
        .h(px(44.0))
        .w_full()
        .flex_shrink_0()
        .px_3()
        .bg(c(t.bg1))
        .border_t_1()
        .border_color(c(t.border))
        .flex()
        .items_center()
        .justify_between()
        .gap_2();

    if let Some(ev) = selected {
        let ev_aud = ev.clone();
        let is_cue = ev.kind == "cue";
        let ev_id = ev.id.clone();

        let mut left = div()
            .flex()
            .items_center()
            .gap_2()
            .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.accent)).child(ev.kind.to_uppercase()))
            .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(ev.label.clone()))
            .child(div().text_xs().text_color(c(t.text2)).child(format!("@ {} (dur {:.2}s)", fmt_time_ms(ev.time), ev.duration)));

        if is_cue {
            for (fi, (short, _)) in FADE_PRESETS.iter().enumerate() {
                let active = ev.fade_override.unwrap_or(3) == fi;
                let id_clone = ev_id.clone();
                left = left.child(
                    div()
                        .id(SharedString::from(format!("insp-fade-{}", fi)))
                        .px_1p5()
                        .py_0p5()
                        .rounded_sm()
                        .bg(if active { c(t.btn_primary) } else { c(t.bg2) })
                        .border_1()
                        .border_color(if active { c(t.accent) } else { c(t.border) })
                        .text_size(px(10.0))
                        .text_color(if active { rgb(0xffffff) } else { c(t.text1) })
                        .cursor_pointer()
                        .on_click(cx.listener(move |a, _, _, cx| {
                            if let Some(e) = a.show.events.iter_mut().find(|x| x.id == id_clone) {
                                e.fade_override = if fi == 3 { None } else { Some(fi) };
                            }
                            a.commit_events_to_active_item();
                            cx.notify();
                        }))
                        .child(*short),
                );
            }
        }

        let id_m = ev.id.clone();
        let id_p = ev.id.clone();
        bar = bar
            .child(left)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .child(tb_btn("insp-nudge-l", "-0.1s", t, cx.listener(move |a, _, _, cx| {
                        if let Some(e) = a.show.events.iter_mut().find(|x| x.id == id_m) {
                            e.time = (e.time - 0.1).max(0.0);
                        }
                        a.commit_events_to_active_item();
                        cx.notify();
                    })))
                    .child(tb_btn("insp-nudge-r", "+0.1s", t, cx.listener(move |a, _, _, cx| {
                        if let Some(e) = a.show.events.iter_mut().find(|x| x.id == id_p) {
                            e.time += 0.1;
                        }
                        a.commit_events_to_active_item();
                        cx.notify();
                    })))
                    .child(tb_btn("insp-snap", "Snap (S)", t, cx.listener(|a, _, _, cx| a.snap_selected_to_playhead(cx))))
                    .child(tb_btn("insp-aud", "Test MIDI", t, cx.listener(move |a, _, _, cx| {
                        a.midi.trigger_event(&ev_aud, a.config.send_go_after_tile);
                        a.toast(format!("Fired {}", ev_aud.label), cx);
                    })))
                    .child(tb_btn("insp-dup", "Duplicate", t, cx.listener(|a, _, _, cx| a.duplicate_selected_event(cx))))
                    .child(
                        div()
                            .id("insp-del")
                            .px_2()
                            .py_1()
                            .rounded_sm()
                            .bg(with_alpha(0xef4444, 0x26))
                            .border_1()
                            .border_color(rgb(0xef4444))
                            .text_xs()
                            .text_color(rgb(0xfca5a5))
                            .cursor_pointer()
                            .on_click(cx.listener(|a, _, _, cx| a.delete_selected_event(cx)))
                            .child("Delete"),
                    ),
            );
    } else {
        bar = bar.child(
            div()
                .text_xs()
                .text_color(c(t.text2))
                .child("Click any block on the timeline to inspect, nudge, set fade override, or test MIDI. Shortcuts: Space (Play/Pause) · S (Snap) · Ctrl+C/V/D · Del"),
        );
    }

    bar
}

fn tb_btn(
    id: &'static str,
    label: &'static str,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2()
        .py_1()
        .rounded_sm()
        .bg(c(t.bg2))
        .border_1()
        .border_color(c(t.border))
        .text_xs()
        .text_color(c(t.text0))
        .cursor_pointer()
        .on_click(on_click)
        .child(label)
}
