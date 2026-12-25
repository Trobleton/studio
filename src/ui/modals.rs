use super::{fmt_time_ms, StudioApp};
use crate::importers::sort_show_events;
use crate::theme::{c, with_alpha};
use gpui::prelude::FluentBuilder;
use gpui::*;

pub fn render_preflight_modal(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let rep = app.validation_report();

    let mut list = div().id("pf-list-scroll").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().gap_2();
    if rep.issues.is_empty() {
        list = list.child(
            div()
                .p_4()
                .rounded_md()
                .bg(with_alpha(0x10b981, 0x20))
                .border_1()
                .border_color(rgb(0x10b981))
                .text_sm()
                .text_color(rgb(0x6ee7b7))
                .child("All preflight checks passed! Show is stage-safe for VRChat / Kohada LX."),
        );
    } else {
        for (idx, issue) in rep.issues.iter().enumerate() {
            let color = match issue.severity.as_str() {
                "error" => 0xef4444,
                "warning" => 0xf59e0b,
                _ => 0x38bdf8,
            };
            let iid = issue.id.clone();
            let jump_t = issue.time;
            list = list.child(
                div()
                    .p_3()
                    .rounded_md()
                    .bg(c(t.bg2))
                    .border_1()
                    .border_color(with_alpha(color, 0x88))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_0p5()
                            .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(rgb(color)).child(format!("[{}] {} @ {}", issue.severity.to_uppercase(), issue.title, fmt_time_ms(issue.time))))
                            .child(div().text_xs().text_color(c(t.text1)).child(issue.detail.clone())),
                    )
                    .child(
                        div()
                            .flex()
                            .gap_1p5()
                            .child(
                                div()
                                    .id(SharedString::from(format!("pf-jump-{}", idx)))
                                    .px_2()
                                    .py_1()
                                    .rounded_sm()
                                    .bg(c(t.bg3))
                                    .text_xs()
                                    .text_color(c(t.text0))
                                    .cursor_pointer()
                                    .on_click(cx.listener(move |a, _, _, cx| {
                                        a.seek_to(jump_t, cx);
                                        a.show_preflight_modal = false;
                                        cx.notify();
                                    }))
                                    .child("Jump"),
                            )
                            .when(issue.fixable, |el| {
                                el.child(
                                    div()
                                        .id(SharedString::from(format!("pf-fix-{}", idx)))
                                        .px_2()
                                        .py_1()
                                        .rounded_sm()
                                        .bg(rgb(0x10b981))
                                        .text_xs()
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(rgb(0xffffff))
                                        .cursor_pointer()
                                        .on_click(cx.listener(move |a, _, _, cx| a.apply_fix(&iid, cx)))
                                        .child("Auto-Fix"),
                                )
                            }),
                    ),
            );
        }
    }

    div()
        .absolute()
        .inset_0()
        .bg(with_alpha(0x000000, 0xaa))
        .flex()
        .items_center()
        .justify_center()
        .child(
            div()
                .w(px(640.0))
                .max_h(px(520.0))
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
                        .child(div().text_base().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child("Preflight Safety Validator"))
                        .child(
                            div()
                                .id("pf-close")
                                .px_2()
                                .py_1()
                                .rounded_sm()
                                .bg(c(t.bg2))
                                .text_xs()
                                .text_color(c(t.text0))
                                .cursor_pointer()
                                .on_click(cx.listener(|a, _, _, cx| {
                                    a.show_preflight_modal = false;
                                    cx.notify();
                                }))
                                .child("Close"),
                        ),
                )
                .child(list),
        )
}

pub fn render_cue_sheet_modal(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement {
    let t = app.theme;
    let sorted = sort_show_events(&app.show.events);

    let mut rows = div().id("cs-list-scroll").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().gap_1();
    for (idx, ev) in sorted.iter().enumerate() {
        let time = ev.time;
        rows = rows.child(
            div()
                .id(SharedString::from(format!("cs-row-{}", idx)))
                .px_2p5()
                .py_1p5()
                .rounded_sm()
                .bg(c(t.bg2))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .on_click(cx.listener(move |a, _, _, cx| {
                    a.seek_to(time, cx);
                    a.show_cue_sheet_modal = false;
                    cx.notify();
                }))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_3()
                        .child(div().w(px(72.0)).text_xs().font_weight(FontWeight::BOLD).text_color(c(t.accent)).child(fmt_time_ms(ev.time)))
                        .child(div().w(px(64.0)).text_size(px(10.0)).text_color(c(t.text2)).child(ev.kind.to_uppercase()))
                        .child(div().text_xs().text_color(c(t.text0)).child(ev.label.clone())),
                )
                .child(div().text_size(px(10.0)).text_color(c(t.text2)).child(format!("{:.2}s", ev.duration))),
        );
    }

    div()
        .absolute()
        .inset_0()
        .bg(with_alpha(0x000000, 0xaa))
        .flex()
        .items_center()
        .justify_center()
        .child(
            div()
                .w(px(640.0))
                .max_h(px(540.0))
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
                        .child(div().text_base().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(format!("Cue Sheet — {} ({} events)", app.show.title, sorted.len())))
                        .child(
                            div()
                                .id("cs-close")
                                .px_2()
                                .py_1()
                                .rounded_sm()
                                .bg(c(t.bg2))
                                .text_xs()
                                .text_color(c(t.text0))
                                .cursor_pointer()
                                .on_click(cx.listener(|a, _, _, cx| {
                                    a.show_cue_sheet_modal = false;
                                    cx.notify();
                                }))
                                .child("Close"),
                        ),
                )
                .child(rows),
        )
}
