use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::Manager;

struct SplashBootState {
    started: Instant,
    revealed: bool,
}
pub(crate) struct SplashBoot(Mutex<SplashBootState>);

impl SplashBoot {
    pub(crate) fn new() -> Self {
        Self(Mutex::new(SplashBootState {
            started: Instant::now(),
            revealed: false,
        }))
    }
}

#[tauri::command]
pub(crate) async fn focus_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    let _ = window.show();
    let _ = window.unminimize();
    #[cfg(target_os = "windows")]
    {
        // Briefly toggle always-on-top so Windows reliably brings Bitter AI
        // in front of apps (Brave, Calculator, Notepad, etc.) that took focus.
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = window.set_always_on_top(false);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        window.set_focus().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub(crate) async fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let currently_max = window.is_maximized().map_err(|e| e.to_string())?;
    if currently_max {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(window.is_maximized().unwrap_or(!currently_max))
}

#[tauri::command]
pub(crate) async fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn window_close(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if window.label() == "splash" {
        app.exit(0);
        return Ok(());
    }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

fn apply_window_mode(window: &tauri::Window, mode: &str) {
    let (mon_w, mon_h) = match window.current_monitor().ok().flatten() {
        Some(m) => {
            let scale = m.scale_factor().max(1.0);
            let sz = m.size();
            ((sz.width as f64) / scale, (sz.height as f64) / scale)
        }
        None => (1366.0, 768.0),
    };

    if mode == "auth" {
        let _ = window.set_resizable(true);
        let _ = window.set_shadow(true);
        if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }
        let target_w = 460.0_f64.min((mon_w - 48.0).max(400.0));
        let target_h = 600.0_f64.min((mon_h - 80.0).max(520.0));
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(420.0, 540.0)));
        let _ = window.set_size(tauri::LogicalSize::new(target_w, target_h));
        let _ = window.center();
    } else if mode == "workspace" {
        let _ = window.set_resizable(true);
        let _ = window.set_shadow(true);
        let min_w = 760.0_f64.min((mon_w - 64.0).max(640.0));
        let min_h = 520.0_f64.min((mon_h - 96.0).max(480.0));
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
        if !window.is_maximized().unwrap_or(false) {
            let _ = window.maximize();
        }
    }
}

pub(crate) fn reveal_main_and_close_splash(app_handle: tauri::AppHandle, mode: &'static str) {
    let started = {
        let state = app_handle.state::<SplashBoot>();
        let Ok(mut guard) = state.0.lock() else {
            return;
        };
        if guard.revealed {
            return;
        }
        guard.revealed = true;
        guard.started
    };

    thread::spawn(move || {
        // Hold the compact Ronin splash just long enough for a crisp presentation (>= 900ms),
        // then immediately trigger the 820ms Katana Slash + 37° Blade-Split Finale and reveal main!
        let min_pre_slash = Duration::from_millis(900);
        if let Some(remaining) = min_pre_slash.checked_sub(started.elapsed()) {
            thread::sleep(remaining);
        }

        if let Some(splash) = app_handle.get_webview_window("splash") {
            let _ = splash.eval(
                "if(typeof window.__bitterTriggerSlash==='function'){window.__bitterTriggerSlash();}else{document.body&&document.body.classList.add('leaving');}",
            );
            thread::sleep(Duration::from_millis(820));
        }

        if let Some(main_win) = app_handle.get_webview_window("main") {
            apply_window_mode(&main_win.as_ref().window(), mode);
            let _ = main_win.show();
            let _ = main_win.set_focus();
        }

        if let Some(splash) = app_handle.get_webview_window("splash") {
            let _ = splash.close();
        }
    });
}

#[tauri::command]
pub(crate) async fn window_set_mode(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    mode: String,
) -> Result<(), String> {
    if window.label() == "main" {
        let already_revealed = app
            .state::<SplashBoot>()
            .0
            .lock()
            .map(|g| g.revealed)
            .unwrap_or(true);
        if !already_revealed {
            let target: &'static str = if mode == "auth" { "auth" } else { "workspace" };
            reveal_main_and_close_splash(app, target);
            return Ok(());
        }
        apply_window_mode(&window.as_ref().window(), &mode);
    }
    Ok(())
}

pub(crate) fn set_splash_status(app_handle: &tauri::AppHandle, msg: &str) {
    if let Some(win) = app_handle
        .get_webview_window("splash")
        .or_else(|| app_handle.get_webview_window("main"))
    {
        let escaped = msg.replace('\\', "\\\\").replace('\'', "\\'");
        let _ = win.eval(&format!(
            "var el = document.getElementById('status'); if (el) el.textContent = '{}';",
            escaped
        ));
    }
}
