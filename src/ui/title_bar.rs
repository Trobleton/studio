use super::{MainTab, StudioApp};
use crate::theme::{all_themes, c, with_alpha, StudioTheme};
use gpui::prelude::FluentBuilder;
use gpui::*;

pub fn render_title_bar(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let port_name = app
        .midi
        .selected_port_name()
        .unwrap_or_else(|| "No MIDI Output".to_string());
    let is_connected = app.midi.is_connected();

    div()
        .h(px(44.0))
        .w_full()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .px_3()
        .bg(c(t.bg1))
        .border_b_1()
        .border_color(c(t.border))
        // Left: Brand + Nav tabs
        .child(
            div()
                .flex()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .w(px(24.0))
                                .h(px(24.0))
                                .rounded_md()
                                .bg(c(t.btn_primary))
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_xs()
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0xffffff))
                                .child("K"),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(c(t.text0))
                                        .child("KOHADA SHOW STUDIO"),
                                )
                                .child(
                                    div()
                                        .text_size(px(9.5))
                                        .text_color(c(t.text2))
                                        .child(format!("GPUI · {}", app.kohada_show.show_name)),
                                ),
                        ),
                )
                .child(div().w(px(1.0)).h(px(20.0)).bg(c(t.border)))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .child(nav_btn("nav-editor", "Timeline Editor", app.active_tab == MainTab::Editor, t, cx.listener(|a, _, _, cx| {
                            a.active_tab = MainTab::Editor;
                            cx.notify();
                        })))
                        .child(nav_btn("nav-launcher", "Show Launcher", app.active_tab == MainTab::Launcher, t, cx.listener(|a, _, _, cx| {
                            a.active_tab = MainTab::Launcher;
                            cx.notify();
                        })))
                        .child(nav_btn("nav-setlist", "Setlists", app.active_tab == MainTab::Setlist, t, cx.listener(|a, _, _, cx| {
                            a.active_tab = MainTab::Setlist;
                            cx.notify();
                        })))
                        .child(nav_btn("nav-midi", "MIDI & Setup", app.active_tab == MainTab::MidiSetup, t, cx.listener(|a, _, _, cx| {
                            a.active_tab = MainTab::MidiSetup;
                            cx.notify();
                        }))),
                ),
        )
        // Right: Actions, Theme, MIDI Port
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(action_btn("btn-import-audio", "+ Audio", false, t, cx.listener(|a, _, _, cx| {
                    a.import_audio_dialog(cx);
                })))
                .child(action_btn("btn-save-show", "Save", true, t, cx.listener(|a, _, _, cx| {
                    a.save_current_show(cx);
                })))
                .child(action_btn("btn-export-kshow", "Export .kshow", false, t, cx.listener(|a, _, _, cx| {
                    a.export_kshow(cx);
                })))
                .child(action_btn("btn-export-mid", "Export .mid", false, t, cx.listener(|a, _, _, cx| {
                    a.export_midi(cx);
                })))
                // Theme Picker button
                .child(
                    div()
                        .id("btn-theme-picker")
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg2))
                        .border_1()
                        .border_color(c(t.border))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap_1()
                        .on_click(cx.listener(|a, _, _, cx| {
                            a.show_theme_picker = !a.show_theme_picker;
                            a.show_midi_picker = false;
                            cx.notify();
                        }))
                        .child(div().w(px(8.0)).h(px(8.0)).rounded_full().bg(c(t.accent)))
                        .child(div().text_xs().text_color(c(t.text1)).child(t.name)),
                )
                // MIDI Port Selector button
                .child(
                    div()
                        .id("btn-midi-picker")
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .bg(c(t.bg2))
                        .border_1()
                        .border_color(if is_connected { with_alpha(0x10b981, 0x88) } else { c(t.border) })
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap_1p5()
                        .on_click(cx.listener(|a, _, _, cx| {
                            a.midi_outputs = a.midi.list_outputs();
                            a.show_midi_picker = !a.show_midi_picker;
                            a.show_theme_picker = false;
                            cx.notify();
                        }))
                        .child(
                            div()
                                .w(px(7.0))
                                .h(px(7.0))
                                .rounded_full()
                                .bg(rgb(if is_connected { 0x10b981 } else { 0xef4444 })),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(c(t.text0))
                                .max_w(px(130.0))
                                .overflow_hidden()
                                .child(port_name),
                        ),
                ),
        )
}

pub fn render_theme_popover(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let themes = all_themes();
    let mut list = div()
        .absolute()
        .top(px(48.0))
        .right(px(140.0))
        .w(px(260.0))
        .p_2()
        .rounded_md()
        .bg(c(t.bg1))
        .border_1()
        .border_color(c(t.border_hi))
        .flex()
        .flex_col()
        .gap_1()
        .child(
            div()
                .px_1()
                .pb_1()
                .text_xs()
                .font_weight(FontWeight::BOLD)
                .text_color(c(t.text1))
                .child("UI Color Theme"),
        );

    for th in themes {
        let is_cur = th.id == t.id;
        let tid = th.id;
        list = list.child(
            div()
                .id(SharedString::from(format!("theme-{}", tid)))
                .px_2()
                .py_1()
                .rounded_sm()
                .cursor_pointer()
                .bg(if is_cur { c(t.bg3) } else { c(t.bg2) })
                .border_1()
                .border_color(if is_cur { c(t.accent) } else { c(t.border) })
                .flex()
                .items_center()
                .justify_between()
                .on_click(cx.listener(move |a, _, _, cx| {
                    a.set_theme(tid, cx);
                }))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(th.name))
                        .child(div().text_size(px(10.0)).text_color(c(t.text2)).child(th.subtitle)),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .children(th.swatches.into_iter().map(|sw| {
                            div()
                                .w(px(10.0))
                                .h(px(10.0))
                                .rounded_full()
                                .bg(rgb(sw))
                                .border_1()
                                .border_color(with_alpha(0xffffff, 0x33))
                        })),
                ),
        );
    }
    list
}

pub fn render_midi_popover(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let selected = app.midi.selected_port_name();

    let mut panel = div()
        .absolute()
        .top(px(48.0))
        .right(px(12.0))
        .w(px(270.0))
        .p_2()
        .rounded_md()
        .bg(c(t.bg1))
        .border_1()
        .border_color(c(t.border_hi))
        .flex()
        .flex_col()
        .gap_1()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .px_1()
                .pb_1()
                .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text1)).child("MIDI Output Port"))
                .child(
                    div()
                        .id("midi-pop-refresh")
                        .text_xs()
                        .text_color(c(t.accent))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| a.refresh_midi_ports(cx)))
                        .child("Refresh"),
                ),
        );

    if app.midi_outputs.is_empty() {
        panel = panel.child(
            div()
                .p_2()
                .text_xs()
                .text_color(c(t.text2))
                .child("No MIDI outputs detected. Open loopMIDI and create a \"KohadaLX\" port."),
        );
    } else {
        for (i, port) in app.midi_outputs.iter().enumerate() {
            let pname = port.name.clone();
            let is_sel = selected.as_deref() == Some(pname.as_str());
            panel = panel.child(
                div()
                    .id(SharedString::from(format!("midi-port-{}", i)))
                    .px_2()
                    .py_1p5()
                    .rounded_sm()
                    .cursor_pointer()
                    .bg(if is_sel { c(t.bg3) } else { c(t.bg2) })
                    .border_1()
                    .border_color(if is_sel { rgb(0x10b981) } else { c(t.border) })
                    .flex()
                    .items_center()
                    .justify_between()
                    .on_click(cx.listener(move |a, _, _, cx| {
                        a.select_midi_port(&pname, cx);
                    }))
                    .child(div().text_xs().text_color(c(t.text0)).child(port.name.clone()))
                    .when(port.is_loop_midi, |el| {
                        el.child(
                            div()
                                .px_1()
                                .rounded_sm()
                                .bg(with_alpha(0x10b981, 0x30))
                                .text_size(px(9.5))
                                .text_color(rgb(0x34d399))
                                .child("loopMIDI"),
                        )
                    }),
            );
        }
    }
    panel
}

fn nav_btn(
    id: &'static str,
    label: &'static str,
    active: bool,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2p5()
        .py_1()
        .rounded_sm()
        .text_xs()
        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .cursor_pointer()
        .bg(if active { c(t.bg3) } else { with_alpha(t.bg0, 0x00) })
        .border_1()
        .border_color(if active { c(t.border_hi) } else { with_alpha(t.bg0, 0x00) })
        .text_color(if active { c(t.text0) } else { c(t.text1) })
        .on_click(on_click)
        .child(label)
}

fn action_btn(
    id: &'static str,
    label: &'static str,
    primary: bool,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2p5()
        .py_1()
        .rounded_sm()
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .cursor_pointer()
        .bg(if primary { c(t.btn_primary) } else { c(t.bg2) })
        .border_1()
        .border_color(if primary { with_alpha(t.accent, 0x88) } else { c(t.border) })
        .text_color(if primary { rgb(0xffffff) } else { c(t.text0) })
        .on_click(on_click)
        .child(label)
}
