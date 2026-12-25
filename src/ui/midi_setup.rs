use super::{MidiWizardTab, StudioApp};
use crate::midi_engine::format_midi_note;
use crate::theme::{
    c, with_alpha, ACCENTS, COLOR_CHIPS, FADE_PRESETS, GROUP_MUTES, ROW_META, SPEED_PRESETS,
    StudioTheme,
};
use gpui::*;

pub fn render_midi_setup(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let map = app.midi.midi_map();
    let selected_port = app.midi.selected_port_name();
    let is_connected = app.midi.is_connected();
    let vrc_flag = format!("--midi={}", selected_port.as_deref().unwrap_or("KohadaLX"));
    let logs = app.midi.logs();

    let wizard_body = match app.midi_wizard_tab {
        MidiWizardTab::Core => {
            let items: &[(&str, u8, &str)] = &[
                ("go", map.go, "GO (Fire Queued Cue)"),
                ("pagePrev", map.page_prev, "Previous Page"),
                ("pageNext", map.page_next, "Next Page"),
                ("release", map.release_all, "Release All Overrides"),
                ("direct", map.direct, "Direct Mode Toggle"),
                ("tap", map.tap, "Tap BPM"),
                ("sync", map.sync, "Bar Sync"),
                ("clear", map.clear_queue, "Clear Queue"),
            ];
            let mut g = div().flex().flex_wrap().gap_2();
            for (k, note, label) in items {
                g = g.child(pair_card(app, k, label, *note, map.channel, cx));
            }
            g.into_any_element()
        }
        MidiWizardTab::Tiles => {
            let page0 = app.kohada_show.pages.first();
            let mut g = div().flex().flex_wrap().gap_2();
            for slot in 0..32 {
                let row = slot / 8;
                let rm = &ROW_META[row];
                let name = page0
                    .and_then(|p| p.cues.get(slot))
                    .map(|c| c.name.clone())
                    .unwrap_or_else(|| format!("{} {}", rm.name, (slot % 8) + 1));
                let note = map.tiles.get(slot).copied().unwrap_or(slot as u8);
                let key = format!("tile_{}", slot);
                g = g.child(pair_card(app, &key, &format!("#{} {}", slot + 1, name), note, map.channel, cx));
            }
            g.into_any_element()
        }
        MidiWizardTab::Hits => {
            let page0 = app.kohada_show.pages.first();
            let mut g = div().flex().flex_wrap().gap_2();
            for h in 0..8 {
                let name = page0
                    .and_then(|p| p.hits.get(h))
                    .map(|x| x.name.clone())
                    .unwrap_or_else(|| format!("HIT {}", h + 1));
                let note = map.hits.get(h).copied().unwrap_or(32 + h as u8);
                let key = format!("hit_{}", h);
                g = g.child(pair_card(app, &key, &name, note, map.channel, cx));
            }
            for acc in ACCENTS {
                let note = map.accents.get(acc.index).copied().unwrap_or(48 + acc.index as u8);
                let key = format!("acc_{}", acc.index);
                g = g.child(pair_card(app, &key, acc.name, note, map.channel, cx));
            }
            g.into_any_element()
        }
        MidiWizardTab::Colors => {
            let mut g = div().flex().flex_wrap().gap_2();
            for chip in COLOR_CHIPS {
                let note = map.colors.get(chip.index).copied().unwrap_or(60 + chip.index as u8);
                let key = format!("col_{}", chip.index);
                g = g.child(pair_card(app, &key, chip.name, note, map.channel, cx));
            }
            g.into_any_element()
        }
        MidiWizardTab::Fx => {
            let mut g = div().flex().flex_wrap().gap_2();
            for (i, (_, lbl)) in FADE_PRESETS.iter().enumerate() {
                let note = map.fades.get(i).copied().unwrap_or(72 + i as u8);
                g = g.child(pair_card(app, &format!("fade_{}", i), lbl, note, map.channel, cx));
            }
            for (i, lbl) in SPEED_PRESETS.iter().enumerate() {
                let note = map.speeds.get(i).copied().unwrap_or(76 + i as u8);
                g = g.child(pair_card(app, &format!("spd_{}", i), &format!("Speed {}", lbl), note, map.channel, cx));
            }
            for (i, lbl) in GROUP_MUTES.iter().enumerate() {
                let note = map.mutes.get(i).copied().unwrap_or(52 + i as u8);
                g = g.child(pair_card(app, &format!("mute_{}", i), lbl, note, map.channel, cx));
            }
            // Grand Master CC
            let cc = map.master_cc;
            g = g.child(
                div()
                    .id("pair-master-cc")
                    .w(px(210.0))
                    .p_2p5()
                    .rounded_sm()
                    .bg(c(t.bg2))
                    .border_1()
                    .border_color(with_alpha(0x10b981, 0x88))
                    .cursor_pointer()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .on_click(cx.listener(move |a, _, _, cx| {
                        a.midi.send_cc(cc, 96, "PAIR: Grand Master");
                        a.midi.send_cc(cc, 102, "PAIR: Grand Master");
                        a.paired_midi_keys.insert("master_cc".into());
                        a.toast("Sent Grand Master CC learn signal", cx);
                    }))
                    .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("Grand Master Fader"))
                    .child(div().text_size(px(10.0)).text_color(rgb(0x34d399)).child(format!("CC {} · Click to Pair", cc))),
            );
            g.into_any_element()
        }
    };

    let mut log_box = div()
        .id("midi-log-scroll")
        .h(px(140.0))
        .overflow_y_scroll()
        .p_2()
        .rounded_sm()
        .bg(c(t.bg_lcd))
        .border_1()
        .border_color(c(t.border))
        .flex()
        .flex_col()
        .gap_0p5();

    if logs.is_empty() {
        log_box = log_box.child(div().text_xs().text_color(c(t.text2)).child("No MIDI messages sent yet."));
    } else {
        for entry in logs.iter().rev().take(40) {
            log_box = log_box.child(
                div()
                    .text_size(px(10.5))
                    .text_color(if entry.sent { c(t.text0) } else { c(t.text2) })
                    .child(format!(
                        "[{}] {} {} — {} {}",
                        entry.timestamp,
                        entry.kind,
                        entry.detail,
                        entry.label,
                        if entry.sent { "" } else { "(no port)" }
                    )),
            );
        }
    }

    div()
        .id("midi-setup-scroll")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .p_5()
        .flex()
        .flex_col()
        .gap_4()
        // Connection + Asset Card
        .child(
            div()
                .p_4()
                .rounded_lg()
                .bg(c(t.bg1))
                .border_1()
                .border_color(c(t.border))
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(div().w(px(10.0)).h(px(10.0)).rounded_full().bg(rgb(if is_connected { 0x10b981 } else { 0xef4444 })))
                                .child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .child(div().text_base().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("VRChat MIDI & Kohada LX Setup"))
                                        .child(div().text_xs().text_color(c(t.text1)).child(format!("VRChat Steam Launch Option: {}", vrc_flag))),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .gap_2()
                                .child(setup_btn("ms-send-go", if app.config.send_go_after_tile { "Auto-GO: ON" } else { "Auto-GO: OFF" }, t, cx.listener(|a, _, _, cx| {
                                    a.config.send_go_after_tile = !a.config.send_go_after_tile;
                                    let _ = a.storage.save_config(&a.config);
                                    cx.notify();
                                })))
                                .child(setup_btn("ms-load-asset", "Load Kohada .asset", t, cx.listener(|a, _, _, cx| a.load_kohada_asset_dialog(cx))))
                                .child(setup_btn("ms-load-atlas", "Override Atlas .png", t, cx.listener(|a, _, _, cx| a.load_atlas_override_dialog(cx))))
                                .child(setup_btn("ms-reload-asset", "Reload Asset", t, cx.listener(|a, _, _, cx| a.reload_kohada_asset(cx)))),
                        ),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(c(t.text2))
                        .child(format!(
                            "Active KohadaShow: {} ({} pages · {} resolved diagram sprites)",
                            app.kohada_show.show_name,
                            app.kohada_show.pages.len(),
                            app.kohada_show.atlas_info.total_resolved_sprites
                        )),
                ),
        )
        // MIDI Learn Wizard
        .child(
            div()
                .p_4()
                .rounded_lg()
                .bg(c(t.bg1))
                .border_1()
                .border_color(c(t.border))
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().text_sm().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("MIDI Learn Pairing Wizard"))
                        .child(
                            div()
                                .flex()
                                .gap_1()
                                .child(wtab("wt-core", "Core", app.midi_wizard_tab == MidiWizardTab::Core, t, cx.listener(|a, _, _, cx| { a.midi_wizard_tab = MidiWizardTab::Core; cx.notify(); })))
                                .child(wtab("wt-tiles", "32 Tiles", app.midi_wizard_tab == MidiWizardTab::Tiles, t, cx.listener(|a, _, _, cx| { a.midi_wizard_tab = MidiWizardTab::Tiles; cx.notify(); })))
                                .child(wtab("wt-hits", "HITs & Accents", app.midi_wizard_tab == MidiWizardTab::Hits, t, cx.listener(|a, _, _, cx| { a.midi_wizard_tab = MidiWizardTab::Hits; cx.notify(); })))
                                .child(wtab("wt-colors", "12 Colors", app.midi_wizard_tab == MidiWizardTab::Colors, t, cx.listener(|a, _, _, cx| { a.midi_wizard_tab = MidiWizardTab::Colors; cx.notify(); })))
                                .child(wtab("wt-fx", "FX & Master", app.midi_wizard_tab == MidiWizardTab::Fx, t, cx.listener(|a, _, _, cx| { a.midi_wizard_tab = MidiWizardTab::Fx; cx.notify(); }))),
                        ),
                )
                .child(wizard_body),
        )
        // Live MIDI Activity Log
        .child(
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("LIVE MIDI OUTPUT MONITOR"))
                        .child(setup_btn("ms-clear-log", "Clear Log", t, cx.listener(|a, _, _, cx| {
                            a.midi.clear_logs();
                            cx.notify();
                        }))),
                )
                .child(log_box),
        )
}

fn pair_card(
    app: &StudioApp,
    key: &str,
    label: &str,
    note: u8,
    channel: u8,
    cx: &mut Context<StudioApp>,
) -> impl IntoElement {
    let t = app.theme;
    let paired = app.paired_midi_keys.contains(key);
    let key_owned = key.to_string();
    let label_owned = label.to_string();

    div()
        .id(SharedString::from(format!("pair-{}", key)))
        .w(px(210.0))
        .p_2p5()
        .rounded_sm()
        .bg(c(t.bg2))
        .border_1()
        .border_color(if paired { rgb(0x10b981) } else { c(t.border) })
        .cursor_pointer()
        .flex()
        .flex_col()
        .gap_0p5()
        .on_click(cx.listener(move |a, _, _, cx| {
            a.midi.send_note_pulse(note, &format!("PAIR: {}", label_owned), 70);
            a.paired_midi_keys.insert(key_owned.clone());
            a.toast(format!("Sent MIDI Learn signal for \"{}\"", label_owned), cx);
        }))
        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(label.to_string()))
        .child(
            div()
                .text_size(px(10.0))
                .text_color(if paired { rgb(0x34d399) } else { c(t.accent) })
                .child(format!("{} · {}", format_midi_note(note, channel), if paired { "Sent" } else { "Send Learn" })),
        )
}

fn wtab(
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
        .bg(if active { c(t.bg3) } else { c(t.bg2) })
        .border_1()
        .border_color(if active { c(t.accent) } else { c(t.border) })
        .text_xs()
        .text_color(if active { c(t.text0) } else { c(t.text1) })
        .cursor_pointer()
        .on_click(on_click)
        .child(label)
}

fn setup_btn(
    id: &'static str,
    label: &'static str,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2p5()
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
