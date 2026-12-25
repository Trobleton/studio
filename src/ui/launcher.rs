use super::light_palette::render_stage_preview;
use super::{fmt_time, MainTab, StudioApp};
use crate::models::Show;
use crate::theme::{c, with_alpha, StudioTheme};
use gpui::prelude::FluentBuilder;
use gpui::*;

pub fn render_launcher(app: &mut StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let stage = app.live_stage_state();
    let preview = render_stage_preview(app, &stage, None, None, 196.0, 96.0);
    let pct = if app.show.duration > 0.0 {
        ((app.current_time / app.show.duration) * 100.0).clamp(0.0, 100.0) as f32
    } else {
        0.0
    };
    let shows = app.saved_shows.clone();
    let active_show_id = app.show.id.clone();

    let mut grid = div().flex().flex_wrap().gap_3();
    if shows.is_empty() {
        grid = grid.child(
            div()
                .p_6()
                .rounded_md()
                .bg(c(t.bg1))
                .border_1()
                .border_color(c(t.border))
                .text_sm()
                .text_color(c(t.text1))
                .child("No saved shows yet. Program a show in the Timeline Editor and click Save."),
        );
    } else {
        for (idx, sh) in shows.into_iter().enumerate() {
            let is_active = sh.id == active_show_id;
            let sh_launch = sh.clone();
            let sh_edit = sh.clone();
            let sh_del = sh.id.clone();
            let title = sh.title.clone();
            let meta = format!(
                "{} · {:.0} BPM · {} events",
                fmt_time(sh.duration),
                sh.bpm,
                sh.events.len()
            );

            grid = grid.child(
                div()
                    .w(px(300.0))
                    .p_3()
                    .rounded_md()
                    .bg(c(t.bg1))
                    .border_1()
                    .border_color(if is_active { c(t.accent) } else { c(t.border) })
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(div().text_sm().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(title))
                            .when(is_active, |el| {
                                el.child(
                                    div()
                                        .px_1p5()
                                        .py_0p5()
                                        .rounded_sm()
                                        .bg(with_alpha(t.accent, 0x2a))
                                        .text_size(px(9.5))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(c(t.accent))
                                        .child("LOADED"),
                                )
                            }),
                    )
                    .child(div().text_xs().text_color(c(t.text2)).child(meta))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1p5()
                            .mt_1()
                            .child(
                                div()
                                    .id(SharedString::from(format!("lnch-go-{}", idx)))
                                    .flex_1()
                                    .py_1p5()
                                    .rounded_sm()
                                    .bg(rgb(0x10b981))
                                    .text_xs()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0xffffff))
                                    .flex()
                                    .justify_center()
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |a, _, _, cx| {
                                        a.load_show(sh_launch.clone(), false, cx);
                                        a.toggle_play_pause(cx);
                                    }))
                                    .child("Launch Live"),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("lnch-ed-{}", idx)))
                                    .px_2p5()
                                    .py_1p5()
                                    .rounded_sm()
                                    .bg(c(t.bg2))
                                    .border_1()
                                    .border_color(c(t.border))
                                    .text_xs()
                                    .text_color(c(t.text0))
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |a, _, _, cx| {
                                        a.load_show(sh_edit.clone(), true, cx);
                                    }))
                                    .child("Edit"),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("lnch-del-{}", idx)))
                                    .px_2()
                                    .py_1p5()
                                    .rounded_sm()
                                    .bg(with_alpha(0xef4444, 0x22))
                                    .text_xs()
                                    .text_color(rgb(0xf87171))
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |a, _, _, cx| {
                                        let _ = a.storage.delete_show(&sh_del);
                                        a.saved_shows = a.storage.list_shows();
                                        a.toast("Deleted saved show", cx);
                                    }))
                                    .child("✕"),
                            ),
                    ),
            );
        }
    }

    div()
        .id("launcher-scroll")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .p_5()
        .flex()
        .flex_col()
        .gap_4()
        // Header
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .child(div().text_lg().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("One-Click Show Launcher"))
                        .child(div().text_xs().text_color(c(t.text1)).child("Launch any programmed Kohada LX stage show with live audio + synchronized MIDI output.")),
                )
                .child(
                    div()
                        .flex()
                        .gap_2()
                        .child(
                            div()
                                .id("lnch-new-show")
                                .px_3()
                                .py_1p5()
                                .rounded_sm()
                                .bg(c(t.btn_primary))
                                .text_xs()
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0xffffff))
                                .cursor_pointer()
                                .on_click(cx.listener(|a, _, _, cx| {
                                    a.load_show(Show::empty(), true, cx);
                                    a.active_tab = MainTab::Editor;
                                }))
                                .child("+ Program New Show"),
                        ),
                ),
        )
        // Live Stage Deck
        .child(
            div()
                .p_4()
                .rounded_lg()
                .bg(c(t.bg1))
                .border_1()
                .border_color(c(t.border_hi))
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_4()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_3()
                                .child(preview)
                                .child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .gap_1p5()
                                        .child(div().text_base().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(app.show.title.clone()))
                                        .child(div().text_xs().text_color(c(t.text1)).child(format!(
                                            "{} / {} · {:.0} BPM · Last: {}",
                                            fmt_time(app.current_time),
                                            fmt_time(app.show.duration),
                                            app.show.bpm,
                                            app.last_triggered_label.as_deref().unwrap_or("—")
                                        )))
                                        .child(
                                            div()
                                                .flex()
                                                .gap_2()
                                                .mt_1()
                                                .child(
                                                    div()
                                                        .id("deck-play")
                                                        .px_4()
                                                        .py_1p5()
                                                        .rounded_sm()
                                                        .bg(rgb(if app.is_playing { 0xef4444 } else { 0x10b981 }))
                                                        .text_xs()
                                                        .font_weight(FontWeight::BOLD)
                                                        .text_color(rgb(0xffffff))
                                                        .cursor_pointer()
                                                        .on_click(cx.listener(|a, _, _, cx| a.toggle_play_pause(cx)))
                                                        .child(if app.is_playing { "PAUSE SHOW" } else { "PLAY SHOW" }),
                                                )
                                                .child(
                                                    div()
                                                        .id("deck-stop")
                                                        .px_3()
                                                        .py_1p5()
                                                        .rounded_sm()
                                                        .bg(c(t.bg2))
                                                        .border_1()
                                                        .border_color(c(t.border))
                                                        .text_xs()
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(c(t.text0))
                                                        .cursor_pointer()
                                                        .on_click(cx.listener(|a, _, _, cx| a.stop_playback(cx)))
                                                        .child("STOP"),
                                                ),
                                        ),
                                ),
                        )
                        // Emergency Stage Controls
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .items_end()
                                .gap_1p5()
                                .child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("EMERGENCY STAGE CONTROLS"))
                                .child(
                                    div()
                                        .flex()
                                        .gap_1p5()
                                        .child(emg_btn("emg-white", "WHITE", 0xe2e8f0, t, cx.listener(|a, _, _, cx| {
                                            let note = a.midi.midi_map().accents[0];
                                            a.midi.send_note_pulse(note, "EMERGENCY WHITE", 60);
                                            a.toast("Sent WHITE toggle", cx);
                                        })))
                                        .child(emg_btn("emg-bo", "BLACKOUT", 0x64748b, t, cx.listener(|a, _, _, cx| {
                                            let note = a.midi.midi_map().accents[1];
                                            a.midi.send_note_pulse(note, "EMERGENCY BLACKOUT", 60);
                                            a.toast("Sent BLACKOUT toggle", cx);
                                        })))
                                        .child(emg_btn("emg-strobe", "STROBE", 0x38bdf8, t, cx.listener(|a, _, _, cx| {
                                            let note = a.midi.midi_map().accents[2];
                                            a.midi.send_note_pulse(note, "EMERGENCY STROBE", 600);
                                            a.toast("Fired 0.6s STROBE", cx);
                                        })))
                                        .child(emg_btn("emg-rel", "RELEASE ALL", 0xef4444, t, cx.listener(|a, _, _, cx| {
                                            let note = a.midi.midi_map().release_all;
                                            a.midi.release_all_holds();
                                            a.midi.send_note_pulse(note, "RELEASE ALL", 60);
                                            a.toast("Sent RELEASE ALL", cx);
                                        }))),
                                ),
                        ),
                )
                // Progress bar
                .child(
                    div()
                        .w_full()
                        .h(px(6.0))
                        .rounded_full()
                        .bg(c(t.bg_lcd))
                        .overflow_hidden()
                        .child(div().h_full().w(relative(pct / 100.0)).bg(c(t.accent))),
                ),
        )
        // Saved Shows Grid
        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("SAVED SHOW LIBRARY"))
        .child(grid)
}

fn emg_btn(
    id: &'static str,
    label: &'static str,
    hex: u32,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2p5()
        .py_1p5()
        .rounded_sm()
        .bg(with_alpha(hex, 0x24))
        .border_1()
        .border_color(rgb(hex))
        .text_xs()
        .font_weight(FontWeight::BOLD)
        .text_color(c(t.text0))
        .cursor_pointer()
        .on_click(on_click)
        .child(label)
}
