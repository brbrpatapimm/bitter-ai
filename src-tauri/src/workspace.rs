use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalCmdResult {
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
pub(crate) fn get_default_local_dir() -> String {
    default_user_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub(crate) async fn pick_local_folder(
    initial_dir: Option<String>,
) -> Result<Option<String>, String> {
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
pub(crate) fn open_in_explorer(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    let target = if trimmed.is_empty() {
        default_user_dir()
    } else {
        let candidate = PathBuf::from(trimmed);
        if !candidate.exists() {
            return Err(format!("Path does not exist: {}", trimmed));
        }
        candidate
    };

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        if target.is_file() {
            cmd.arg(format!("/select,{}", target.display()));
        } else {
            cmd.arg(&target);
        }
        cmd.spawn()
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
pub(crate) fn run_local_command(command: String, cwd: String) -> Result<LocalCmdResult, String> {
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
