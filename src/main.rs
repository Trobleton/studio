mod audio_engine;
mod importers;
mod kohada_parser;
mod midi_engine;
mod midi_exporter;
mod models;
mod storage;
mod theme;
mod ui;

use gpui::*;
use ui::StudioApp;

fn main() {
    let platform = std::rc::Rc::new(
        gpui_platform_windows::WindowsPlatform::new(false)
            .expect("Failed to initialize Windows GPUI platform"),
    );
    gpui::Application::with_platform(platform).run(|cx: &mut App| {
        let bounds = Bounds::centered(None, size(px(1440.0), px(900.0)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: Some("Kohada Show Studio".into()),
                    ..Default::default()
                }),
                window_min_size: Some(size(px(900.0), px(600.0))),
                ..Default::default()
            },
            |window, cx| {
                let view = cx.new(StudioApp::new);
                let handle = view.read(cx).focus_handle.clone();
                window.focus(&handle, cx);
                view
            },
        )
        .detach();
    });
}
