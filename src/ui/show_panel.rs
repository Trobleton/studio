use super::{fmt_time, StudioApp};
use crate::models::{now_millis, ShowItem};
use crate::theme::{c, with_alpha};
use gpui::*;

pub fn render_show_panel(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let song_count = app.show.items.iter().filter(|i| i.kind == "song").count();
    let break_count = app.show.items.iter().filter(|i| i.kind == "break").count();
    let total_sec: f64 = app.show.items.iter().map(|i| i.duration).sum();
    let active_id = app.show.active_item_id.clone();

    let mut list = div().id("show-panel-scroll").flex_1().min_h_0().overflow_y_scroll().p_2().flex().flex_col().gap_1p5();

    if app.show.items.is_empty() {
        list = list.child(
            div()
                .p_4()
                .rounded_md()
                .bg(c(t.bg2))
                .border_1()
                .border_color(c(t.border))
                .flex()
                .flex_col()
                .items_center()
                .gap_2()
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child("No songs in this show yet"))
                .child(div().text_size(px(11.0)).text_color(c(t.text2)).child("Import an MP3/WAV/OGG/FLAC track or a .kplan.json show plan."))
                .child(
                    div()
                        .id("empty-add-audio")
                        .mt_1()
                        .px_3()
                        .py_1p5()
                        .rounded_sm()
                        .bg(c(t.btn_primary))
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0xffffff))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| a.import_audio_dialog(cx)))
                        .child("+ Import Song Audio"),
                ),
        );
    } else {
        let mut song_num = 0usize;
        for (idx, item) in app.show.items.iter().enumerate() {
            let is_song = item.kind == "song";
            if is_song {
                song_num += 1;
            }
            let is_active = active_id.as_deref() == Some(item.id.as_str());
            let item_id = item.id.clone();
            let item_id_del = item.id.clone();
            let badge = if is_song {
                format!("#{}", song_num)
            } else {
                "BRK".to_string()
            };

            list = list.child(
                div()
                    .id(SharedString::from(format!("show-item-{}", idx)))
                    .p_2()
                    .rounded_md()
                    .cursor_pointer()
                    .bg(if is_active { c(t.bg3) } else { c(t.bg2) })
                    .border_1()
                    .border_color(if is_active { c(t.accent) } else { c(t.border) })
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .on_click(cx.listener(move |a, _, _, cx| {
                        a.select_show_item(&item_id, cx);
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .min_w_0()
                            .child(
                                div()
                                    .px_1p5()
                                    .py_0p5()
                                    .rounded_sm()
                                    .bg(if is_song { with_alpha(t.accent, 0x26) } else { with_alpha(0xf59e0b, 0x26) })
                                    .text_size(px(10.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(if is_song { c(t.accent) } else { rgb(0xfbbf24) })
                                    .child(badge),
                            )
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .min_w_0()
                                    .child(
                                        div()
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(c(t.text0))
                                            .overflow_hidden()
                                            .child(item.title.clone()),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(10.0))
                                            .text_color(c(t.text2))
                                            .child(if is_song {
                                                format!("{} · {:.0} BPM · {} evts", fmt_time(item.duration), item.bpm, item.events.len())
                                            } else {
                                                format!("Break · {}", fmt_time(item.duration))
                                            }),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("del-item-{}", idx)))
                            .px_1p5()
                            .py_0p5()
                            .rounded_sm()
                            .bg(with_alpha(0xef4444, 0x22))
                            .text_size(px(10.0))
                            .text_color(rgb(0xf87171))
                            .cursor_pointer()
                            .on_click(cx.listener(move |a, _, _, cx| {
                                a.show.items.retain(|it| it.id != item_id_del);
                                a.show.active_item_id = a.show.items.first().map(|i| i.id.clone());
                                a.show.sync_top_level_from_active();
                                cx.notify();
                            }))
                            .child("✕"),
                    ),
            );
        }
    }

    div()
        .size_full()
        .flex()
        .flex_col()
        .child(
            div()
                .p_3()
                .border_b_1()
                .border_color(c(t.border))
                .flex()
                .flex_col()
                .gap_1p5()
                .child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("ACTIVE SHOW"))
                .child(div().text_sm().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(app.show.title.clone()))
                .child(
                    div()
                        .text_xs()
                        .text_color(c(t.text1))
                        .child(format!("{} song(s) · {} break(s) · {}", song_count, break_count, fmt_time(total_sec))),
                )
                .child(
                    div()
                        .mt_1()
                        .flex()
                        .gap_1p5()
                        .child(
                            div()
                                .id("sp-add-song")
                                .flex_1()
                                .py_1()
                                .rounded_sm()
                                .bg(c(t.btn_primary))
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(rgb(0xffffff))
                                .flex()
                                .justify_center()
                                .cursor_pointer()
                                .on_click(cx.listener(|a, _, _, cx| a.import_audio_dialog(cx)))
                                .child("+ Song"),
                        )
                        .child(
                            div()
                                .id("sp-add-break")
                                .flex_1()
                                .py_1()
                                .rounded_sm()
                                .bg(c(t.bg2))
                                .border_1()
                                .border_color(c(t.border))
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(c(t.text0))
                                .flex()
                                .justify_center()
                                .cursor_pointer()
                                .on_click(cx.listener(|a, _, _, cx| {
                                    let id = format!("brk_{}", now_millis());
                                    a.show.items.push(ShowItem {
                                        id: id.clone(),
                                        kind: "break".into(),
                                        title: "Stage Intermission".into(),
                                        audio_path: String::new(),
                                        audio_name: String::new(),
                                        duration: 15.0,
                                        bpm: 120.0,
                                        sections: vec![],
                                        events: vec![],
                                        markers: vec![],
                                        tracks: None,
                                        break_mode: Some("manual".into()),
                                        lighting_action: Some("ambient".into()),
                                        notes: Some(String::new()),
                                    });
                                    a.show.active_item_id = Some(id);
                                    cx.notify();
                                }))
                                .child("+ Break"),
                        ),
                ),
        )
        .child(list)
}
