#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct ServerChild(Mutex<Option<Child>>);
struct GatewayChild(Mutex<Option<Child>>);
struct SplashBootState {
    started: Instant,
    revealed: bool,
}
struct SplashBoot(Mutex<SplashBootState>);

#[cfg(target_os = "windows")]
mod win_job {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::sync::OnceLock;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            h_job: *mut c_void,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    static JOB_HANDLE: OnceLock<usize> = OnceLock::new();

    fn get_or_create_job() -> Option<*mut c_void> {
        let raw = *JOB_HANDLE.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return 0;
            }
            let mut info: JobObjectExtendedLimitInformation = zeroed();
            info.basic_limit_information.limit_flags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            let ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                &info as *const _ as *const c_void,
                size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if ok == 0 {
                let _ = CloseHandle(job);
                return 0;
            }
            job as usize
        });
        if raw == 0 {
            None
        } else {
            Some(raw as *mut c_void)
        }
    }

    /// Binds a spawned child process to a Windows Job Object with KILL_ON_JOB_CLOSE so
    /// even force-kills, crashes, or NSIS updates immediately terminate bundled node.exe processes.
    pub fn bind_child_to_kill_on_exit(child: &Child) {
        if let Some(job) = get_or_create_job() {
            unsafe {
                let _ = AssignProcessToJobObject(job, child.as_raw_handle() as *mut c_void);
            }
        }
    }
}

fn terminate_child_tree(child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let pid = child.id().to_string();
        let _ = Command::new("taskkill")
            .args(["/PID", &pid, "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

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
            .or_else(|_| {
                Command::new("explorer")
                    .arg(trimmed)
                    .spawn()
            })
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
async fn focus_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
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
async fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
async fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let currently_max = window.is_maximized().map_err(|e| e.to_string())?;
    if currently_max {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(window.is_maximized().unwrap_or(!currently_max))
}

#[tauri::command]
async fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
async fn window_close(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "splash" {
        app.exit(0);
        return Ok(());
    }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
async fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn launch_updater_and_exit(app: tauri::AppHandle, script_path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let requested = PathBuf::from(script_path.trim());
        let canonical = fs::canonicalize(&requested)
            .map_err(|e| format!("Invalid updater script path: {}", e))?;
        let temp_root = fs::canonicalize(std::env::temp_dir())
            .unwrap_or_else(|_| std::env::temp_dir());

        let canonical_lc = canonical.to_string_lossy().to_lowercase();
        let temp_lc = temp_root.to_string_lossy().to_lowercase();
        let file_name = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");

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

fn reveal_main_and_close_splash(app_handle: tauri::AppHandle, mode: &'static str) {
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
async fn window_set_mode(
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalCmdResult {
    output: String,
    exit_code: i32,
    cwd: String,
}

fn default_user_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let downloads = PathBuf::from(&profile).join("Downloads");
        if downloads.is_dir() {
            return downloads;
        }
        let home = PathBuf::from(profile);
        if home.is_dir() {
            return home;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn is_dangerous_local_cmd(cmd: &str) -> Option<&'static str> {
    // Check each shell segment (split on ;, |, &, newline) so PowerShell cmdlets like
    // Format-Table, Format-List, -Format, or normal strings never trigger false positives.
    for raw_seg in cmd.split(|c| c == ';' || c == '|' || c == '&' || c == '\n' || c == '\r') {
        let seg = raw_seg.trim().to_lowercase();
        if seg.is_empty() {
            continue;
        }
        // Only block actual drive formatting: `format c:`, `format.com d:`, `format-volume`
        if seg.starts_with("format-volume") {
            return Some("Disk format command is blocked.");
        }
        if let Some(rest) = seg
            .strip_prefix("format ")
            .or_else(|| seg.strip_prefix("format.com "))
        {
            let target = rest.trim_start();
            let bytes = target.as_bytes();
            if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
                return Some("Disk format command is blocked.");
            }
        }
        if seg == "diskpart" || seg.starts_with("diskpart ") {
            return Some("diskpart command is blocked.");
        }
        if seg == "bcdedit" || seg.starts_with("bcdedit ") {
            return Some("bcdedit command is blocked.");
        }
        if seg.starts_with("cipher ") && seg.contains("/w") {
            return Some("Disk wipe command is blocked.");
        }
        if (seg.starts_with("shutdown ") || seg.starts_with("shutdown.exe "))
            && (seg.contains("/s") || seg.contains("/r"))
        {
            return Some("OS shutdown/restart command is blocked.");
        }
        if seg == "restart-computer"
            || seg.starts_with("restart-computer ")
            || seg == "stop-computer"
            || seg.starts_with("stop-computer ")
        {
            return Some("OS shutdown/restart command is blocked.");
        }
        if seg.starts_with("rm -rf /") || seg.starts_with("rm -fr /") {
            return Some("Root deletion command is blocked.");
        }
    }
    None
}

#[tauri::command]
fn get_default_local_dir() -> String {
    default_user_dir().to_string_lossy().to_string()
}

#[tauri::command]
async fn pick_local_folder(initial_dir: Option<String>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let start_dir = initial_dir
                .filter(|p| !p.trim().is_empty() && Path::new(p.trim()).is_dir())
                .unwrap_or_else(|| default_user_dir().to_string_lossy().to_string());
            let escaped_start = start_dir.replace('\'', "''");

            // Modern Windows Vista/10/11 IFileOpenDialog (FOS_PICKFOLDERS) with FolderBrowserDialog fallback
            let ps_script = format!(
                r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$startDir = '{escaped_start}'
try {{
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class BitterFolderPicker {{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(
        [MarshalAs(UnmanagedType.LPWStr)] string pszPath,
        IntPtr pbc,
        [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialog {{}}

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog {{
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
    }}

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {{
        void BindToHandler(IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid bhid, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }}

    public static string Pick(string initialDir) {{
        var dialog = (IFileDialog)new FileOpenDialog();
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | 0x00000020u | 0x00000040u);
        dialog.SetTitle("Select Workspace Folder");
        if (!string.IsNullOrEmpty(initialDir)) {{
            try {{
                IShellItem startItem;
                SHCreateItemFromParsingName(initialDir, IntPtr.Zero, typeof(IShellItem).GUID, out startItem);
                dialog.SetFolder(startItem);
            }} catch {{}}
        }}
        int hr = dialog.Show(IntPtr.Zero);
        if (hr != 0) return "";
        IShellItem result;
        dialog.GetResult(out result);
        string path;
        result.GetDisplayName(0x80058000u, out path);
        return path ?? "";
    }}
}}
"@ -ErrorAction Stop
$picked = [BitterFolderPicker]::Pick($startDir)
if ($picked) {{ Write-Output $picked }}
}} catch {{
  Add-Type -AssemblyName System.Windows.Forms
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = "Select Workspace Folder"
  $dlg.SelectedPath = $startDir
  $dlg.ShowNewFolderButton = $true
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{
    Write-Output $dlg.SelectedPath
  }}
}}"#
            );

            let out = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-STA",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    &ps_script,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Failed to open folder picker: {}", e))?;

            let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if picked.is_empty() {
                Ok(None)
            } else {
                Ok(Some(picked))
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = initial_dir;
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_in_explorer(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    let target = if trimmed.is_empty() || !Path::new(trimmed).exists() {
        default_user_dir()
    } else {
        PathBuf::from(trimmed)
    };

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Failed to open File Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn run_local_command(command: String, cwd: String) -> Result<LocalCmdResult, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Command is empty.".into());
    }
    if let Some(reason) = is_dangerous_local_cmd(trimmed) {
        return Ok(LocalCmdResult {
            output: reason.to_string(),
            exit_code: 126,
            cwd,
        });
    }

    let mut active_dir = PathBuf::from(cwd.trim());
    if !active_dir.is_dir() {
        active_dir = default_user_dir();
    }

    // Handle pure `cd <dir>` natively so CWD persists across calls
    if trimmed.eq_ignore_ascii_case("cd") {
        return Ok(LocalCmdResult {
            output: active_dir.to_string_lossy().to_string(),
            exit_code: 0,
            cwd: active_dir.to_string_lossy().to_string(),
        });
    }
    if let Some(rest) = trimmed
        .strip_prefix("cd ")
        .or_else(|| trimmed.strip_prefix("CD "))
        .or_else(|| trimmed.strip_prefix("Set-Location "))
    {
        if !rest.contains(';') && !rest.contains("&&") && !rest.contains('|') {
            let raw_target = rest.trim().trim_matches('"').trim_matches('\'');
            let target_path = if raw_target == "~" {
                default_user_dir()
            } else {
                let p = PathBuf::from(raw_target);
                if p.is_absolute() {
                    p
                } else {
                    active_dir.join(p)
                }
            };
            if target_path.is_dir() {
                let resolved = fs::canonicalize(&target_path).unwrap_or(target_path);
                let clean = resolved
                    .to_string_lossy()
                    .trim_start_matches(r"\\?\")
                    .to_string();
                return Ok(LocalCmdResult {
                    output: format!("Active directory: {}", clean),
                    exit_code: 0,
                    cwd: clean,
                });
            } else {
                return Ok(LocalCmdResult {
                    output: format!("Directory not found: {}", raw_target),
                    exit_code: 1,
                    cwd: active_dir.to_string_lossy().to_string(),
                });
            }
        }
    }

    #[cfg(target_os = "windows")]
    let mut proc = {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", trimmed])
            .current_dir(&active_dir)
            .creation_flags(CREATE_NO_WINDOW);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut proc = {
        let mut c = Command::new("sh");
        c.args(["-c", trimmed]).current_dir(&active_dir);
        c
    };

    match proc.output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            let mut combined = String::new();
            if !stdout.trim().is_empty() {
                combined.push_str(stdout.trim_end());
            }
            if !stderr.trim().is_empty() {
                if !combined.is_empty() {
                    combined.push('\n');
                }
                combined.push_str(stderr.trim_end());
            }
            if combined.is_empty() {
                combined.push_str("(completed with no output)");
            }
            if combined.len() > 24000 {
                let mut end = 24000;
                while end > 0 && !combined.is_char_boundary(end) {
                    end -= 1;
                }
                combined.truncate(end);
                combined.push_str("\n... (output truncated)");
            }
            Ok(LocalCmdResult {
                output: combined,
                exit_code: out.status.code().unwrap_or(0),
                cwd: active_dir.to_string_lossy().to_string(),
            })
        }
        Err(e) => Ok(LocalCmdResult {
            output: format!("Failed to run command: {}", e),
            exit_code: 1,
            cwd: active_dir.to_string_lossy().to_string(),
        }),
    }
}

fn port_free_all(port: u16) -> bool {
    if TcpListener::bind(("127.0.0.1", port)).is_err() {
        return false;
    }
    match TcpListener::bind(("::1", port)) {
        Ok(_) => true,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => false,
        // Ignore AddrNotAvailable / unsupported address family when IPv6 loopback is disabled on Windows
        Err(_) => true,
    }
}

fn pick_port() -> u16 {
    if port_free_all(3000) {
        return 3000;
    }
    for _ in 0..10 {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", 0)) {
            if let Ok(addr) = l.local_addr() {
                let p = addr.port();
                drop(l);
                if port_free_all(p) {
                    return p;
                }
            }
        }
    }
    if port_free_all(3456) {
        return 3456;
    }
    if let Ok(l) = TcpListener::bind(("127.0.0.1", 0)) {
        if let Ok(addr) = l.local_addr() {
            return addr.port();
        }
    }
    3456
}

fn load_env_file(path: &Path, cmd: &mut Command) {
    if let Ok(contents) = fs::read_to_string(path) {
        for raw_line in contents.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((key, val)) = line.split_once('=') {
                let k = key.trim();
                let v = val.trim().trim_matches('"').trim_matches('\'');
                if !k.is_empty() {
                    cmd.env(k, v);
                }
            }
        }
    }
}

fn pick_gateway_port() -> u16 {
    if port_free_all(3001) {
        return 3001;
    }
    for p in [3011, 3021, 3031, 3101] {
        if port_free_all(p) {
            return p;
        }
    }
    if let Ok(l) = TcpListener::bind(("127.0.0.1", 0)) {
        if let Ok(addr) = l.local_addr() {
            return addr.port();
        }
    }
    3011
}

fn is_gateway_http_ready(port: u16) -> bool {
    if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let req = format!(
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            port
        );
        if stream.write_all(req.as_bytes()).is_ok() {
            let mut buf = [0u8; 64];
            if let Ok(n) = stream.read(&mut buf) {
                if n > 0 && buf.starts_with(b"HTTP/") {
                    return true;
                }
            }
        }
    }
    false
}

fn wait_for_gateway_ready(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if is_gateway_http_ready(port) {
            return true;
        }
        thread::sleep(Duration::from_millis(180));
    }
    false
}

fn wait_for_http_ready(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(2000)));
            let req = format!(
                "GET /api/health HTTP/1.1\r\nHost: localhost:{}\r\nConnection: close\r\n\r\n",
                port
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 32];
                if let Ok(n) = stream.read(&mut buf) {
                    if n > 0 && buf.starts_with(b"HTTP/") {
                        return true;
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(120));
    }
    false
}

fn set_splash_status(app_handle: &tauri::AppHandle, msg: &str) {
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

fn main() {
    let app = tauri::Builder::default()
        .manage(ServerChild(Mutex::new(None)))
        .manage(GatewayChild(Mutex::new(None)))
        .manage(SplashBoot(Mutex::new(SplashBootState {
            started: Instant::now(),
            revealed: false,
        })))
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
            focus_main_window,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            launch_updater_and_exit,
            window_set_mode,
            get_default_local_dir,
            run_local_command,
            pick_local_folder,
            open_in_explorer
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

                    // Auto-start embedded FreeLLMAPI gateway if no local FreeLLMAPI is already listening on 3001
                    let mut managed_gateway_port: Option<u16> = None;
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
                            let mut gw_cmd = Command::new(&node_bin);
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
                                if let Ok(mut guard) = app.state::<GatewayChild>().0.lock() {
                                    *guard = Some(gw_child);
                                }
                                managed_gateway_port = Some(gw_port);
                            }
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

                    // Override env with embedded managed gateway if Tauri spawned it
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

    app.run(|app_handle, event| {
        if let RunEvent::Exit | RunEvent::ExitRequested { .. } = event {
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
        }
    });
}
