#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{Manager, RunEvent, WindowEvent};

mod process;
mod resident;
mod window;
mod workspace;

use process::{
    is_gateway_http_ready, load_env_file, pick_gateway_port, pick_port, terminate_child_tree,
    wait_for_http_ready,
};
use resident::{CloseAction, ResidentLifecycle, ResidentLifecycleSnapshot};
use window::{reveal_main_and_close_splash, set_splash_status};

#[cfg(target_os = "windows")]
use process::win_job;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct ServerChild(Mutex<Option<Child>>);
struct GatewayChild(Mutex<Option<Child>>);
#[tauri::command]
fn open_desktop_auth(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
        || trimmed.contains('@')
    {
        return Err("URL is not allowed".into());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("URL is not allowed".into());
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        // Pass URL strictly out-of-band via environment variable (zero PowerShell string interpolation)
        let opened = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:BITTER_EXT_URL",
            ])
            .env("BITTER_EXT_URL", trimmed)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .or_else(|_| Command::new("explorer").arg(trimmed).spawn())
            .or_else(|_| {
                Command::new("rundll32")
                    .args(["url.dll,FileProtocolHandler", trimmed])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
            });

        opened.map_err(|e| format!("Failed to open browser: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["--", trimmed])
            .spawn()
            .map_err(|e| format!("Failed to open browser: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .args(["--", trimmed])
            .spawn()
            .map_err(|e| format!("Failed to open browser: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
fn launch_updater_and_exit(app: tauri::AppHandle, script_path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let requested = PathBuf::from(script_path.trim());
        let canonical = fs::canonicalize(&requested)
            .map_err(|e| format!("Invalid updater script path: {}", e))?;
        let temp_root =
            fs::canonicalize(std::env::temp_dir()).unwrap_or_else(|_| std::env::temp_dir());

        let canonical_lc = canonical.to_string_lossy().to_lowercase();
        let temp_lc = temp_root.to_string_lossy().to_lowercase();
        let file_name = canonical.file_name().and_then(|n| n.to_str()).unwrap_or("");

        if !canonical.is_file()
            || !canonical_lc.starts_with(&temp_lc)
            || !file_name.starts_with("BitterAI-updater-")
            || !file_name.to_lowercase().ends_with(".ps1")
        {
            return Err("Updater script failed confinement validation".into());
        }

        // Spawn directly from bitter-ai.exe in the user's interactive Session 1 desktop,
        // explicitly broken away from any Windows Job Object and outside ServerChild's
        // process tree so exiting Bitter AI never kills the updater or hides the relaunched UI.
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        // Strip Windows \\?\ extended-length prefix from canonical path for clean PowerShell -File handling
        let clean_script_path = {
            let raw = canonical.to_string_lossy().to_string();
            PathBuf::from(raw.strip_prefix(r"\\?\").unwrap_or(&raw))
        };

        let build_cmd = |flags: u32| {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(&clean_script_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(flags);
            c
        };

        // Try CREATE_BREAKAWAY_FROM_JOB first; if a parent Job Object forbids breakaway (ERROR_ACCESS_DENIED),
        // seamlessly fall back to CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW.
        build_cmd(CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
            .spawn()
            .or_else(|_| build_cmd(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW).spawn())
            .map_err(|e| format!("Failed to spawn updater script: {}", e))?;

        let handle = app.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(180));
            handle.exit(0);
        });
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, script_path);
        Err("Auto-update launcher is only supported on Windows".into())
    }
}

#[tauri::command]
fn set_resident_worker_mode(app: tauri::AppHandle, enabled: bool) -> bool {
    let state = app.state::<ResidentLifecycle>();
    state.set_resident_enabled(enabled);
    state.is_resident_enabled()
}

#[tauri::command]
fn get_resident_worker_mode(app: tauri::AppHandle) -> bool {
    app.state::<ResidentLifecycle>().is_resident_enabled()
}

#[tauri::command]
fn get_resident_lifecycle_state(app: tauri::AppHandle) -> ResidentLifecycleSnapshot {
    app.state::<ResidentLifecycle>().snapshot()
}

#[tauri::command]
fn restore_main_window(app: tauri::AppHandle) -> bool {
    let state = app.state::<ResidentLifecycle>();
    state.restore_visible();
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return true;
    }
    false
}

#[tauri::command]
fn request_full_exit(app: tauri::AppHandle) {
    app.state::<ResidentLifecycle>().request_full_exit();
    app.exit(0);
}

fn main() {
    let app = tauri::Builder::default()
        .manage(ServerChild(Mutex::new(None)))
        .manage(GatewayChild(Mutex::new(None)))
        .manage(ResidentLifecycle::default())
        .manage(window::SplashBoot::new())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let lifecycle = window.app_handle().state::<ResidentLifecycle>();
                    match lifecycle.handle_window_close_request() {
                        CloseAction::HideToTray => {
                            api.prevent_close();
                            let _ = window.hide();
                        }
                        CloseAction::KeepVisibleTrayUnavailable => {
                            // Never hide into an unreachable background worker when tray restore is unavailable.
                            api.prevent_close();
                        }
                        CloseAction::ExitNormally => {}
                    }
                }
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() != "main" {
                return;
            }
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let path = payload.url().path().to_string();
                let handle = webview.app_handle().clone();
                if path.starts_with("/login") {
                    reveal_main_and_close_splash(handle, "auth");
                } else if path.starts_with("/app") {
                    // WorkspaceShell invokes window_set_mode("workspace") once DOM paints.
                    // Safety fallback: if IPC doesn't fire within 2.2s, reveal main cleanly.
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(2200));
                        reveal_main_and_close_splash(handle, "workspace");
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_desktop_auth,
            window::focus_main_window,
            window::window_minimize,
            window::window_toggle_maximize,
            window::window_is_maximized,
            window::window_close,
            window::window_start_dragging,
            launch_updater_and_exit,
            window::window_set_mode,
            set_resident_worker_mode,
            get_resident_worker_mode,
            get_resident_lifecycle_state,
            restore_main_window,
            request_full_exit,
            workspace::get_default_local_dir,
            workspace::run_local_command,
            workspace::pick_local_folder,
            workspace::open_in_explorer
        ])
        .setup(|app| {
            // Force live runtime WM_SETICON on Windows taskbar for both splash & main windows
            for label in ["splash", "main"] {
                if let Some(win) = app.get_webview_window(label) {
                    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png")) {
                        let _ = win.set_icon(icon);
                    }
                }
            }

            #[cfg(not(debug_assertions))]
            {
                let resource_dir = app.path().resource_dir()?;
                let mut candidates = vec![
                    resource_dir.join("resources").join("server"),
                    resource_dir.join("server"),
                ];
                if let Ok(exe_path) = std::env::current_exe() {
                    if let Some(exe_dir) = exe_path.parent() {
                        candidates.push(exe_dir.join("resources").join("server"));
                        candidates
                            .push(exe_dir.join("..").join("..").join("resources").join("server"));
                    }
                }
                let server_dir = candidates
                    .into_iter()
                    .find(|dir| dir.join("server.js").exists())
                    .unwrap_or_else(|| resource_dir.join("resources").join("server"));
                let server_js = server_dir.join("server.js");

                if !server_js.exists() {
                    let handle = app.handle().clone();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(400));
                        set_splash_status(
                            &handle,
                            "Server bundle not found. Please reinstall Bitter AI.",
                        );
                    });
                } else {
                    // Purge stale Next.js disk route-cache ONLY when the installed app version changed
                    // (avoiding needless disk I/O on every ordinary app launch).
                    let next_dir = server_dir.join(".next");
                    let ver_stamp = server_dir.join(".bitter-cache-version");
                    let current_ver = env!("CARGO_PKG_VERSION");
                    let cached_ver = fs::read_to_string(&ver_stamp).unwrap_or_default();
                    if cached_ver.trim() != current_ver {
                        let _ = fs::remove_dir_all(next_dir.join("cache"));
                        let _ = fs::remove_dir_all(next_dir.join("server").join("route-cache"));
                        let _ = fs::write(&ver_stamp, current_ver);
                    }

                    let port = pick_port();
                    let bundled_node = server_dir.join("node.exe");
                    let node_bin = if bundled_node.exists() {
                        bundled_node
                    } else {
                        Path::new("node").to_path_buf()
                    };

                    // Pre-assign embedded FreeLLMAPI gateway port (fast 120ms check) and spawn gateway
                    // in a parallel background thread so Next.js server.js starts booting immediately.
                    let mut managed_gateway_port: Option<u16> = None;
                    let mut pending_gateway_spawn: Option<(PathBuf, u16)> = None;
                    if !is_gateway_http_ready(3001) {
                        let mut gw_candidates = vec![
                            resource_dir.join("resources").join("freellmapi"),
                            resource_dir.join("freellmapi"),
                        ];
                        if let Ok(exe_path) = std::env::current_exe() {
                            if let Some(exe_dir) = exe_path.parent() {
                                gw_candidates.push(exe_dir.join("resources").join("freellmapi"));
                                gw_candidates.push(
                                    exe_dir.join("..").join("..").join("resources").join("freellmapi"),
                                );
                            }
                        }
                        if let Some(gw_dir) = gw_candidates
                            .into_iter()
                            .find(|dir| dir.join("boot.mjs").exists())
                        {
                            let gw_port = pick_gateway_port();
                            managed_gateway_port = Some(gw_port);
                            pending_gateway_spawn = Some((gw_dir, gw_port));
                        }
                    }

                    let mut cmd = Command::new(&node_bin);
                    cmd.arg(&server_js)
                        .current_dir(&server_dir)
                        .env("PORT", port.to_string())
                        .env("HOSTNAME", "127.0.0.1")
                        .env("NODE_ENV", "production")
                        .env("BITTER_LOCAL_MODE", "1")
                        .stdout(Stdio::null())
                        .stderr(Stdio::null());

                    load_env_file(&server_dir.join(".env.local"), &mut cmd);
                    if let Ok(exe_path) = std::env::current_exe() {
                        if let Some(exe_dir) = exe_path.parent() {
                            load_env_file(&exe_dir.join(".env.local"), &mut cmd);
                        }
                    }

                    // Override env with embedded managed gateway if Tauri will manage it
                    if let Some(gw_port) = managed_gateway_port {
                        cmd.env("BITTER_MANAGED_GATEWAY", "1")
                            .env("FREELLMAPI_BASE_URL", format!("http://127.0.0.1:{}/v1", gw_port));
                    }

                    #[cfg(target_os = "windows")]
                    {
                        const CREATE_NO_WINDOW: u32 = 0x08000000;
                        cmd.creation_flags(CREATE_NO_WINDOW);
                    }

                    match cmd.spawn() {
                        Ok(child) => {
                            #[cfg(target_os = "windows")]
                            win_job::bind_child_to_kill_on_exit(&child);
                            if let Ok(mut guard) = app.state::<ServerChild>().0.lock() {
                                *guard = Some(child);
                            }

                            // Spawn embedded gateway concurrently on a background thread now that server.js is booting
                            if let Some((gw_dir, gw_port)) = pending_gateway_spawn {
                                let gw_node = node_bin.clone();
                                let gw_handle = app.handle().clone();
                                thread::spawn(move || {
                                    let mut gw_cmd = Command::new(&gw_node);
                                    gw_cmd
                                        .arg(gw_dir.join("boot.mjs"))
                                        .current_dir(&gw_dir)
                                        .env("PORT", gw_port.to_string())
                                        .env("HOST", "127.0.0.1")
                                        .env("NODE_ENV", "production")
                                        .stdout(Stdio::null())
                                        .stderr(Stdio::null());

                                    #[cfg(target_os = "windows")]
                                    {
                                        const CREATE_NO_WINDOW: u32 = 0x08000000;
                                        gw_cmd.creation_flags(CREATE_NO_WINDOW);
                                    }

                                    if let Ok(gw_child) = gw_cmd.spawn() {
                                        #[cfg(target_os = "windows")]
                                        win_job::bind_child_to_kill_on_exit(&gw_child);
                                        if let Ok(mut guard) = gw_handle.state::<GatewayChild>().0.lock() {
                                            *guard = Some(gw_child);
                                        }
                                    }
                                });
                            }

                            let handle = app.handle().clone();
                            thread::spawn(move || {
                                if wait_for_http_ready(port, Duration::from_secs(20)) {
                                    // Navigate immediately once Next.js responds — NEVER block splash on
                                    // embedded FreeLLMAPI gateway boot! FreeLLMAPI finishes warming in parallel
                                    // while WebView2 renders /app and WorkspaceShell refreshes models in background.
                                    let _ = managed_gateway_port;
                                    if let Some(main_win) = handle.get_webview_window("main") {
                                        let url_str = format!("http://localhost:{}/app?desktopReady=1", port);
                                        if let Ok(url) = url_str.parse() {
                                            let _ = main_win.navigate(url);
                                        }
                                    }
                                } else {
                                    set_splash_status(
                                        &handle,
                                        "Local server failed to respond. Close and reopen Bitter AI.",
                                    );
                                }
                            });
                        }
                        Err(_) => {
                            let handle = app.handle().clone();
                            thread::spawn(move || {
                                thread::sleep(Duration::from_millis(400));
                                set_splash_status(
                                    &handle,
                                    "Gagal menjalankan runtime Node lokal.",
                                );
                            });
                        }
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Bitter AI");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let lifecycle = app_handle.state::<ResidentLifecycle>();
            if lifecycle.should_prevent_implicit_exit() {
                api.prevent_exit();
                return;
            }
            lifecycle.request_full_exit();
            if let Ok(mut guard) = app_handle.state::<ServerChild>().0.lock() {
                if let Some(mut child) = guard.take() {
                    terminate_child_tree(&mut child);
                }
            }
            if let Ok(mut guard) = app_handle.state::<GatewayChild>().0.lock() {
                if let Some(mut child) = guard.take() {
                    terminate_child_tree(&mut child);
                }
            }
            lifecycle.mark_stopped();
        }
        RunEvent::Exit => {
            let lifecycle = app_handle.state::<ResidentLifecycle>();
            if let Ok(mut guard) = app_handle.state::<ServerChild>().0.lock() {
                if let Some(mut child) = guard.take() {
                    terminate_child_tree(&mut child);
                }
            }
            if let Ok(mut guard) = app_handle.state::<GatewayChild>().0.lock() {
                if let Some(mut child) = guard.take() {
                    terminate_child_tree(&mut child);
                }
            }
            lifecycle.mark_stopped();
        }
        _ => {}
    });
}
