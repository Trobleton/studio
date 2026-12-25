use super::{fmt_time, StudioApp};
use crate::theme::{c, with_alpha};
use gpui::prelude::FluentBuilder;
use gpui::*;

pub fn render_setlist(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let active_sl = app
        .active_setlist_id
        .as_ref()
        .and_then(|id| app.setlists.iter().find(|s| &s.id == id))
        .cloned();

    let mut sl_tabs = div().flex().items_center().gap_1p5();
    for (idx, sl) in app.setlists.iter().enumerate() {
        let is_active = app.active_setlist_id.as_deref() == Some(sl.id.as_str());
        let id = sl.id.clone();
        sl_tabs = sl_tabs.child(
            div()
                .id(SharedString::from(format!("sl-tab-{}", idx)))
                .px_3()
                .py_1()
                .rounded_sm()
                .bg(if is_active { c(t.bg3) } else { c(t.bg2) })
                .border_1()
                .border_color(if is_active { c(t.accent) } else { c(t.border) })
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(c(t.text0))
                .cursor_pointer()
                .on_click(cx.listener(move |a, _, _, cx| {
                    a.active_setlist_id = Some(id.clone());
                    cx.notify();
                }))
                .child(sl.title.clone()),
        );
    }

    let mut queue = div().flex().flex_col().gap_2();
    if let Some(ref sl) = active_sl {
        if sl.entries.is_empty() {
            queue = queue.child(
                div()
                    .p_4()
                    .rounded_md()
                    .bg(c(t.bg1))
                    .border_1()
                    .border_color(c(t.border))
                    .text_xs()
                    .text_color(c(t.text2))
                    .child("Setlist is empty. Click a saved show on the right to add it to this setlist."),
            );
        } else {
            for (idx, ent) in sl.entries.iter().enumerate() {
                let show_opt = ent
                    .show_id
                    .as_ref()
                    .and_then(|sid| app.saved_shows.iter().find(|s| &s.id == sid))
                    .cloned();
                let sl_id = sl.id.clone();
                let ent_id = ent.id.clone();
                queue = queue.child(
                    div()
                        .p_3()
                        .rounded_md()
                        .bg(c(t.bg1))
                        .border_1()
                        .border_color(c(t.border))
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2p5()
                                .child(
                                    div()
                                        .w(px(24.0))
                                        .h(px(24.0))
                                        .rounded_sm()
                                        .bg(with_alpha(t.accent, 0x26))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .text_xs()
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(c(t.accent))
                                        .child(format!("{}", idx + 1)),
                                )
                                .child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .child(div().text_sm().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(ent.title.clone()))
                                        .child(div().text_xs().text_color(c(t.text2)).child(fmt_time(ent.duration))),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .gap_1p5()
                                .when_some(show_opt, |el, sh| {
                                    el.child(
                                        div()
                                            .id(SharedString::from(format!("sl-play-{}", idx)))
                                            .px_3()
                                            .py_1()
                                            .rounded_sm()
                                            .bg(rgb(0x10b981))
                                            .text_xs()
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(rgb(0xffffff))
                                            .cursor_pointer()
                                            .on_click(cx.listener(move |a, _, _, cx| {
                                                a.load_show(sh.clone(), false, cx);
                                                a.toggle_play_pause(cx);
                                            }))
                                            .child("Play"),
                                    )
                                })
                                .child(
                                    div()
                                        .id(SharedString::from(format!("sl-rem-{}", idx)))
                                        .px_2()
                                        .py_1()
                                        .rounded_sm()
                                        .bg(with_alpha(0xef4444, 0x22))
                                        .text_xs()
                                        .text_color(rgb(0xf87171))
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |a, _, _, cx| {
                                            if let Some(sl_mut) = a.setlists.iter_mut().find(|s| s.id == sl_id) {
                                                sl_mut.entries.retain(|e| e.id != ent_id);
                                                let _ = a.storage.save_setlist(sl_mut);
                                            }
                                            cx.notify();
                                        }))
                                        .child("✕"),
                                ),
                        ),
                );
            }
        }
    }

    let mut library = div().flex().flex_col().gap_1p5();
    for (idx, sh) in app.saved_shows.iter().enumerate() {
        let sh_clone = sh.clone();
        library = library.child(
            div()
                .id(SharedString::from(format!("sl-add-sh-{}", idx)))
                .p_2()
                .rounded_sm()
                .bg(c(t.bg2))
                .border_1()
                .border_color(c(t.border))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .on_click(cx.listener(move |a, _, _, cx| {
                    a.add_show_to_active_setlist(&sh_clone, cx);
                }))
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(sh.title.clone()))
                .child(div().text_xs().text_color(c(t.accent)).child("+ Add")),
        );
    }

    div()
        .flex_1()
        .min_h_0()
        .p_5()
        .flex()
        .flex_col()
        .gap_4()
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .child(div().text_lg().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("Live Setlist Runner"))
                        .child(div().text_xs().text_color(c(t.text1)).child("Chain saved shows for full concert sets in VRChat.")),
                )
                .child(
                    div()
                        .id("sl-new-btn")
                        .px_3()
                        .py_1p5()
                        .rounded_sm()
                        .bg(c(t.btn_primary))
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xffffff))
                        .cursor_pointer()
                        .on_click(cx.listener(|a, _, _, cx| a.create_new_setlist(cx)))
                        .child("+ New Setlist"),
                ),
        )
        .child(sl_tabs)
        .child(
            div()
                .flex_1()
                .min_h_0()
                .flex()
                .gap_4()
                .child(div().id("sl-queue-scroll").flex_1().overflow_y_scroll().child(queue))
                .child(
                    div()
                        .w(px(280.0))
                        .p_3()
                        .rounded_md()
                        .bg(c(t.bg1))
                        .border_1()
                        .border_color(c(t.border))
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("ADD SAVED SHOWS"))
                        .child(div().id("sl-lib-scroll").flex_1().overflow_y_scroll().child(library)),
                ),
        )
}
