use super::{PaletteSort, PaletteTab, StudioApp};
use crate::importers::METAL_MACROS;
use crate::models::{LiveStageState, SpriteRect};
use crate::theme::{
    c, with_alpha, ACCENTS, COLOR_CHIPS, FADE_PRESETS, GROUP_MUTES, ROW_META, SPEED_PRESETS,
    StudioTheme,
};
use gpui::*;

pub fn render_stage_preview(
    app: &mut StudioApp,
    stage: &LiveStageState,
    preview_label: Option<&str>,
    preview_sprite: Option<&SpriteRect>,
    width: f32,
    height: f32,
) -> impl IntoElement + use<> {
    let t = app.theme;
    let sprite = preview_sprite.or(stage.active_sprite.as_ref());
    let render_img = sprite.and_then(|sp| app.atlas_cache.get_sprite_image(sp, &app.kohada_show.atlases));

    let label = preview_label
        .map(|s| s.to_string())
        .or_else(|| stage.active_hit_label.clone())
        .or_else(|| stage.active_cue_label.clone())
        .unwrap_or_else(|| "Stage Idle".to_string());

    let mut box_el = div()
        .relative()
        .w(px(width))
        .h(px(height))
        .rounded_md()
        .overflow_hidden()
        .bg(c(t.bg_lcd))
        .border_1()
        .border_color(c(t.border_hi))
        .flex()
        .items_center()
        .justify_center();

    if let Some(image_arc) = render_img {
        box_el = box_el.child(
            img(ImageSource::Render(image_arc))
                .w_full()
                .h_full()
                .object_fit(ObjectFit::Contain),
        );
    } else {
        box_el = box_el.child(
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap_1()
                .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.accent)).child(label.clone()))
                .child(div().text_size(px(10.0)).text_color(c(t.text2)).child("Load KohadaShow .asset for diagram previews")),
        );
    }

    // Color tint overlay
    if let Some(hex) = stage.color_tint {
        box_el = box_el.child(div().absolute().inset_0().bg(with_alpha(hex, 0x38)));
    }
    // Grand master dimming
    if stage.master_pct < 100 {
        let dim_alpha = (((100 - stage.master_pct) as f32 / 100.0) * 210.0) as u8;
        box_el = box_el.child(div().absolute().inset_0().bg(with_alpha(0x000000, dim_alpha)));
    }
    if stage.blackout {
        box_el = box_el.child(
            div()
                .absolute()
                .inset_0()
                .bg(with_alpha(0x000000, 0xe8))
                .flex()
                .items_center()
                .justify_center()
                .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(rgb(0xef4444)).child("BLACKOUT")),
        );
    } else if stage.white_house {
        box_el = box_el.child(div().absolute().inset_0().bg(with_alpha(0xffffff, 0x88)));
    }
    if stage.strobe {
        box_el = box_el.child(
            div()
                .absolute()
                .top_1()
                .right_1()
                .px_1p5()
                .py_0p5()
                .rounded_sm()
                .bg(rgb(0x38bdf8))
                .text_size(px(9.0))
                .font_weight(FontWeight::BOLD)
                .text_color(rgb(0x000000))
                .child("STROBE"),
        );
    }

    // Bottom HUD pill
    box_el.child(
        div()
            .absolute()
            .bottom_0()
            .left_0()
            .right_0()
            .px_2()
            .py_0p5()
            .bg(with_alpha(0x000000, 0xb8))
            .flex()
            .items_center()
            .justify_between()
            .child(div().text_size(px(10.0)).font_weight(FontWeight::SEMIBOLD).text_color(rgb(0xf8fafc)).overflow_hidden().child(label))
            .child(div().text_size(px(9.5)).text_color(c(t.accent)).child(format!("GM {}%", stage.master_pct))),
    )
}

pub fn render_light_palette(
    app: &mut StudioApp,
    _window: &mut Window,
    cx: &mut Context<StudioApp>,
) -> impl IntoElement + use<> {
    let t = app.theme;
    let stage = app.live_stage_state();
    let hover = app.hover_preview.clone();
    let preview = render_stage_preview(
        app,
        &stage,
        hover.as_ref().map(|(l, _)| l.as_str()),
        hover.as_ref().and_then(|(_, s)| s.as_ref()),
        308.0,
        118.0,
    );

    let tabs = div()
        .px_2()
        .py_1p5()
        .border_b_1()
        .border_color(c(t.border))
        .flex()
        .items_center()
        .gap_1()
        .child(ptab("pt-cues", "Cues", app.palette_tab == PaletteTab::Cues, t, cx.listener(|a, _, _, cx| {
            a.palette_tab = PaletteTab::Cues;
            cx.notify();
        })))
        .child(ptab("pt-hits", "HITs", app.palette_tab == PaletteTab::Hits, t, cx.listener(|a, _, _, cx| {
            a.palette_tab = PaletteTab::Hits;
            cx.notify();
        })))
        .child(ptab("pt-colors", "Colors", app.palette_tab == PaletteTab::Colors, t, cx.listener(|a, _, _, cx| {
            a.palette_tab = PaletteTab::Colors;
            cx.notify();
        })))
        .child(ptab("pt-fx", "FX", app.palette_tab == PaletteTab::Fx, t, cx.listener(|a, _, _, cx| {
            a.palette_tab = PaletteTab::Fx;
            cx.notify();
        })))
        .child(ptab("pt-macros", "Macros", app.palette_tab == PaletteTab::Macros, t, cx.listener(|a, _, _, cx| {
            a.palette_tab = PaletteTab::Macros;
            cx.notify();
        })));

    let content = match app.palette_tab {
        PaletteTab::Cues => render_cues_list(app, cx).into_any_element(),
        PaletteTab::Hits => render_hits_list(app, cx).into_any_element(),
        PaletteTab::Colors => render_colors_list(app, cx).into_any_element(),
        PaletteTab::Fx => render_fx_list(app, cx).into_any_element(),
        PaletteTab::Macros => render_macros_list(app, cx).into_any_element(),
    };

    div()
        .size_full()
        .flex()
        .flex_col()
        // Live Stage Preview Monitor
        .child(
            div()
                .p_2p5()
                .border_b_1()
                .border_color(c(t.border))
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("STAGE PREVIEW MONITOR"))
                        .child(div().text_size(px(10.0)).text_color(c(t.text1)).child(format!("{} · {}", stage.fade_label, stage.speed_label))),
                )
                .child(preview),
        )
        .child(tabs)
        .child(div().id("palette-scroll").flex_1().min_h_0().overflow_y_scroll().p_2().child(content))
}

fn render_cues_list(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement + use<> {
    let t = app.theme;
    let mut wrap = div().flex().flex_col().gap_2();

    // Sort / Page controls
    let mut controls = div().flex().items_center().justify_between().gap_1().child(
        div()
            .flex()
            .gap_1()
            .child(ptab("sort-grp", "By Group", app.palette_sort == PaletteSort::ByGroup, t, cx.listener(|a, _, _, cx| {
                a.palette_sort = PaletteSort::ByGroup;
                cx.notify();
            })))
            .child(ptab("sort-pg", "By Page", app.palette_sort == PaletteSort::ByPage, t, cx.listener(|a, _, _, cx| {
                a.palette_sort = PaletteSort::ByPage;
                cx.notify();
            })))
            .child(ptab("sort-az", "A-Z", app.palette_sort == PaletteSort::Alpha, t, cx.listener(|a, _, _, cx| {
                a.palette_sort = PaletteSort::Alpha;
                cx.notify();
            }))),
    );

    if app.palette_sort == PaletteSort::ByPage {
        let mut pg_row = div().flex().gap_1();
        for (idx, _p) in app.kohada_show.pages.iter().enumerate() {
            pg_row = pg_row.child(ptab(
                SharedString::from(format!("pg-btn-{}", idx)),
                format!("P{}", idx + 1),
                app.palette_page == idx,
                t,
                cx.listener(move |a, _, _, cx| {
                    a.palette_page = idx;
                    cx.notify();
                }),
            ));
        }
        controls = controls.child(pg_row);
    }
    wrap = wrap.child(controls);

    // Gather cues
    let mut all_cues: Vec<_> = if app.palette_sort == PaletteSort::ByPage {
        app.kohada_show
            .pages
            .get(app.palette_page)
            .map(|p| p.cues.iter().filter(|c| !c.empty).cloned().collect())
            .unwrap_or_default()
    } else {
        app.kohada_show
            .pages
            .iter()
            .flat_map(|p| p.cues.iter().filter(|c| !c.empty).cloned())
            .collect()
    };

    if app.palette_sort == PaletteSort::Alpha {
        all_cues.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    } else if app.palette_sort == PaletteSort::ByGroup {
        all_cues.sort_by_key(|c| (c.row, c.page, c.slot));
    }

    for (idx, cue) in all_cues.into_iter().enumerate() {
        let rm = ROW_META.get(cue.row).unwrap_or(&ROW_META[0]);
        let page = cue.page;
        let slot = cue.slot;
        let name = cue.name.clone();
        let sprite = cue.sprite.clone();

        wrap = wrap.child(
            div()
                .id(SharedString::from(format!("pal-cue-{}", idx)))
                .px_2()
                .py_1p5()
                .rounded_sm()
                .bg(c(t.bg2))
                .border_1()
                .border_color(with_alpha(rm.hex, 0x55))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .on_hover(cx.listener(move |a, hovered, _, cx| {
                    if *hovered {
                        a.hover_preview = Some((name.clone(), sprite.clone()));
                    } else {
                        a.hover_preview = None;
                    }
                    cx.notify();
                }))
                .on_click(cx.listener(move |a, _, _, cx| {
                    a.insert_cue(page, slot, cx);
                }))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1p5()
                        .min_w_0()
                        .child(div().w(px(6.0)).h(px(18.0)).rounded_sm().bg(rgb(rm.hex)))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .min_w_0()
                                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).overflow_hidden().child(cue.name.clone()))
                                .child(div().text_size(px(9.5)).text_color(c(t.text2)).child(format!("P{} · {} · {:.1}bt", cue.page + 1, rm.name, cue.fade_beats))),
                        ),
                )
                .child(div().text_size(px(10.0)).text_color(c(t.accent)).child("+ Add")),
        );
    }

    wrap
}

fn render_hits_list(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement + use<> {
    let t = app.theme;
    let mut wrap = div().flex().flex_col().gap_1p5();

    wrap = wrap.child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("STAGE ACCENTS"));
    for acc in ACCENTS {
        let idx = acc.index;
        wrap = wrap.child(
            div()
                .id(SharedString::from(format!("pal-acc-{}", idx)))
                .px_2p5()
                .py_1p5()
                .rounded_sm()
                .bg(c(t.bg2))
                .border_1()
                .border_color(with_alpha(acc.hex, 0x77))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .on_click(cx.listener(move |a, _, _, cx| a.insert_accent(idx, cx)))
                .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(acc.name))
                .child(div().text_size(px(10.0)).text_color(c(t.accent)).child(if acc.is_hold { "HOLD" } else { "TOGGLE" })),
        );
    }

    wrap = wrap.child(div().mt_2().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("HOLDABLE HIT PADS"));
    let mut counter = 0usize;
    for page in &app.kohada_show.pages {
        for hit in &page.hits {
            if hit.empty {
                continue;
            }
            let p = hit.page;
            let hi = hit.index;
            let name = hit.name.clone();
            let sp = hit.sprite.clone();
            let id_num = counter;
            counter += 1;
            wrap = wrap.child(
                div()
                    .id(SharedString::from(format!("pal-hit-{}", id_num)))
                    .px_2p5()
                    .py_1p5()
                    .rounded_sm()
                    .bg(c(t.bg2))
                    .border_1()
                    .border_color(with_alpha(0x06b6d4, 0x66))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_between()
                    .on_hover(cx.listener(move |a, hovered, _, cx| {
                        a.hover_preview = if *hovered { Some((name.clone(), sp.clone())) } else { None };
                        cx.notify();
                    }))
                    .on_click(cx.listener(move |a, _, _, cx| a.insert_hit(p, hi, cx)))
                    .child(div().text_xs().font_weight(FontWeight::SEMIBOLD).text_color(c(t.text0)).child(format!("P{} · {}", p + 1, hit.name)))
                    .child(div().text_size(px(10.0)).text_color(rgb(0x22d3ee)).child("+ HIT")),
            );
        }
    }
    wrap
}

fn render_colors_list(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement + use<> {
    let t = app.theme;
    let mut wrap = div().flex().flex_wrap().gap_1p5();
    for chip in COLOR_CHIPS {
        let idx = chip.index;
        wrap = wrap.child(
            div()
                .id(SharedString::from(format!("pal-col-{}", idx)))
                .w(px(146.0))
                .px_2()
                .py_1p5()
                .rounded_sm()
                .bg(c(t.bg2))
                .border_1()
                .border_color(with_alpha(chip.hex, 0x88))
                .cursor_pointer()
                .flex()
                .items_center()
                .gap_2()
                .on_click(cx.listener(move |a, _, _, cx| a.insert_color(idx, cx)))
                .child(div().w(px(14.0)).h(px(14.0)).rounded_full().bg(rgb(chip.hex)))
                .child(div().text_xs().text_color(c(t.text0)).child(chip.name)),
        );
    }
    wrap
}

fn render_fx_list(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement + use<> {
    let t = app.theme;
    let mut wrap = div().flex().flex_col().gap_2();

    // Fade presets
    wrap = wrap.child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("FADE OVERRIDES"));
    let mut fade_row = div().flex().flex_wrap().gap_1();
    for (idx, (_, label)) in FADE_PRESETS.iter().enumerate() {
        fade_row = fade_row.child(fx_btn(format!("fx-fade-{}", idx), *label, 0x8b5cf6, t, cx.listener(move |a, _, _, cx| {
            a.insert_fx("fade", idx, cx);
        })));
    }
    wrap = wrap.child(fade_row);

    // Speed presets
    wrap = wrap.child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("SPEED"));
    let mut spd_row = div().flex().gap_1();
    for (idx, label) in SPEED_PRESETS.iter().enumerate() {
        spd_row = spd_row.child(fx_btn(format!("fx-spd-{}", idx), *label, 0x6366f1, t, cx.listener(move |a, _, _, cx| {
            a.insert_fx("speed", idx, cx);
        })));
    }
    wrap = wrap.child(spd_row);

    // Grand Master presets
    wrap = wrap.child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("GRAND MASTER"));
    let mut gm_row = div().flex().flex_wrap().gap_1();
    for pct in [100usize, 85, 70, 50, 25, 0] {
        gm_row = gm_row.child(fx_btn(format!("fx-gm-{}", pct), format!("{}%", pct), 0x10b981, t, cx.listener(move |a, _, _, cx| {
            a.insert_fx("master", pct, cx);
        })));
    }
    wrap = wrap.child(gm_row);

    // Group Mutes
    wrap = wrap.child(div().text_size(px(10.0)).font_weight(FontWeight::BOLD).text_color(c(t.text2)).child("GROUP MUTES"));
    let mut mute_row = div().flex().flex_wrap().gap_1();
    for (idx, label) in GROUP_MUTES.iter().enumerate() {
        mute_row = mute_row.child(fx_btn(format!("fx-mute-{}", idx), *label, 0xf59e0b, t, cx.listener(move |a, _, _, cx| {
            a.insert_fx("mute", idx, cx);
        })));
    }
    wrap = wrap.child(mute_row);

    // Release All
    wrap = wrap.child(
        div()
            .id("fx-release-all")
            .mt_1()
            .py_1p5()
            .rounded_sm()
            .bg(with_alpha(0xef4444, 0x2a))
            .border_1()
            .border_color(rgb(0xef4444))
            .text_xs()
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0xfca5a5))
            .flex()
            .justify_center()
            .cursor_pointer()
            .on_click(cx.listener(|a, _, _, cx| a.insert_fx("release", 0, cx)))
            .child("RELEASE ALL OVERRIDES"),
    );

    wrap
}

fn render_macros_list(app: &StudioApp, cx: &mut Context<StudioApp>) -> impl IntoElement + use<> {
    let t = app.theme;
    let mut wrap = div().flex().flex_col().gap_1p5();
    for m in METAL_MACROS {
        let mid = m.id;
        wrap = wrap.child(
            div()
                .id(SharedString::from(format!("pal-mac-{}", mid)))
                .p_2()
                .rounded_sm()
                .bg(c(t.bg2))
                .border_1()
                .border_color(with_alpha(m.hex, 0x66))
                .cursor_pointer()
                .flex()
                .flex_col()
                .gap_0p5()
                .on_click(cx.listener(move |a, _, _, cx| a.insert_macro(mid, cx)))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().text_xs().font_weight(FontWeight::BOLD).text_color(c(t.text0)).child(m.name))
                        .child(
                            div()
                                .px_1()
                                .rounded_sm()
                                .bg(with_alpha(m.hex, 0x2e))
                                .text_size(px(9.5))
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(m.hex))
                                .child(m.badge),
                        ),
                )
                .child(div().text_size(px(10.0)).text_color(c(t.text2)).child(m.sub)),
        );
    }
    wrap
}

fn ptab(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    active: bool,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2()
        .py_1()
        .rounded_sm()
        .text_size(px(11.0))
        .font_weight(if active { FontWeight::BOLD } else { FontWeight::MEDIUM })
        .cursor_pointer()
        .bg(if active { c(t.bg3) } else { c(t.bg2) })
        .border_1()
        .border_color(if active { c(t.accent) } else { c(t.border) })
        .text_color(if active { c(t.text0) } else { c(t.text1) })
        .on_click(on_click)
        .child(label.into())
}

fn fx_btn(
    id: String,
    label: impl Into<SharedString>,
    hex: u32,
    t: StudioTheme,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(SharedString::from(id))
        .px_2()
        .py_1()
        .rounded_sm()
        .bg(c(t.bg2))
        .border_1()
        .border_color(with_alpha(hex, 0x77))
        .text_xs()
        .text_color(c(t.text0))
        .cursor_pointer()
        .on_click(on_click)
        .child(label.into())
}
