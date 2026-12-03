fn main() {
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/128x128.png");

    let attrs = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_desktop_auth",
            "focus_main_window",
            "window_minimize",
            "window_toggle_maximize",
            "window_is_maximized",
            "window_close",
            "window_start_dragging",
            "window_set_mode",
            "get_default_local_dir",
            "run_local_command",
            "pick_local_folder",
            "open_in_explorer",
        ]),
    );
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
