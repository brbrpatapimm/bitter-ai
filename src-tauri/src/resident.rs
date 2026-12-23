use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Mutex;

/// Explicit native resident lifecycle phases (Card 57).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ResidentPhase {
    Visible = 0,
    HiddenResident = 1,
    Draining = 2,
    Stopped = 3,
    Recovery = 4,
}

impl ResidentPhase {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Visible => "visible",
            Self::HiddenResident => "hidden_resident",
            Self::Draining => "draining",
            Self::Stopped => "stopped",
            Self::Recovery => "recovery",
        }
    }

    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::HiddenResident,
            2 => Self::Draining,
            3 => Self::Stopped,
            4 => Self::Recovery,
            _ => Self::Visible,
        }
    }
}

/// Decision returned when the user clicks the main window close button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Hide window and keep the resident worker alive (only when opt-in AND tray restore path verified).
    HideToTray,
    /// Opt-in resident mode is enabled, but OS tray restore path is unavailable: keep window visible.
    KeepVisibleTrayUnavailable,
    /// Resident mode is OFF or Full Exit was requested: exit normally and terminate owned child processes.
    ExitNormally,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ResidentLifecycleSnapshot {
    pub phase: String,
    pub resident_enabled: bool,
    pub tray_available: bool,
    pub full_exit_requested: bool,
    pub instance_lock_held: bool,
}

/// Opt-in resident worker lifecycle state for the desktop shell.
/// Defaults to `resident_enabled = false` (legacy close-exits behavior) and `tray_available = false`
/// until an OS tray / verified restore path is registered.
pub struct ResidentLifecycle {
    resident_enabled: AtomicBool,
    tray_available: AtomicBool,
    full_exit_requested: AtomicBool,
    phase: AtomicU8,
    lock_path: Mutex<Option<PathBuf>>,
}

impl Default for ResidentLifecycle {
    fn default() -> Self {
        Self {
            resident_enabled: AtomicBool::new(false),
            tray_available: AtomicBool::new(false),
            full_exit_requested: AtomicBool::new(false),
            phase: AtomicU8::new(ResidentPhase::Visible as u8),
            lock_path: Mutex::new(None),
        }
    }
}

pub const TRAY_MENU_OPEN_ID: &str = "tray_open_bitter";
pub const TRAY_MENU_STATUS_ID: &str = "tray_status";
pub const TRAY_MENU_FULL_EXIT_ID: &str = "tray_full_exit";

/// Canonical keyboard-accessible tray menu labels.
pub fn tray_menu_items() -> [(&'static str, &'static str, bool); 3] {
    [
        (TRAY_MENU_OPEN_ID, "Open Bitter", true),
        (TRAY_MENU_STATUS_ID, "Status: Active", false),
        (TRAY_MENU_FULL_EXIT_ID, "Full Exit", true),
    ]
}

impl ResidentLifecycle {
    #[allow(dead_code)]
    pub fn set_tray_available(&self, available: bool) {
        self.tray_available.store(available, Ordering::SeqCst);
    }

    /// Sets `tray_available` strictly based on actual OS tray registration outcome.
    /// If registration fails while hidden, restores phase to `Visible` so the app is never stranded.
    pub fn record_tray_registration(&self, succeeded: bool) -> bool {
        self.tray_available.store(succeeded, Ordering::SeqCst);
        if !succeeded && self.phase() == ResidentPhase::HiddenResident {
            self.phase
                .store(ResidentPhase::Visible as u8, Ordering::SeqCst);
        }
        succeeded
    }

    /// Handles runtime tray icon loss: disables tray hiding and signals caller to restore any hidden window.
    #[allow(dead_code)]
    pub fn handle_tray_icon_lost(&self) -> bool {
        self.tray_available.store(false, Ordering::SeqCst);
        let was_hidden = self.phase() == ResidentPhase::HiddenResident;
        if was_hidden {
            self.phase
                .store(ResidentPhase::Visible as u8, Ordering::SeqCst);
        }
        was_hidden
    }

    pub fn is_tray_available(&self) -> bool {
        self.tray_available.load(Ordering::SeqCst)
    }

    pub fn set_resident_enabled(&self, enabled: bool) {
        self.resident_enabled.store(enabled, Ordering::SeqCst);
        if enabled {
            self.full_exit_requested.store(false, Ordering::SeqCst);
        }
    }

    pub fn is_resident_enabled(&self) -> bool {
        self.resident_enabled.load(Ordering::SeqCst)
    }

    pub fn phase(&self) -> ResidentPhase {
        ResidentPhase::from_u8(self.phase.load(Ordering::SeqCst))
    }

    #[allow(dead_code)]
    pub fn enter_recovery(&self) {
        self.phase
            .store(ResidentPhase::Recovery as u8, Ordering::SeqCst);
    }

    pub fn restore_visible(&self) {
        self.phase
            .store(ResidentPhase::Visible as u8, Ordering::SeqCst);
    }

    pub fn request_full_exit(&self) {
        self.full_exit_requested.store(true, Ordering::SeqCst);
        self.phase
            .store(ResidentPhase::Draining as u8, Ordering::SeqCst);
    }

    pub fn mark_stopped(&self) {
        self.phase
            .store(ResidentPhase::Stopped as u8, Ordering::SeqCst);
        self.release_instance_lock();
    }

    pub fn is_full_exit_requested(&self) -> bool {
        self.full_exit_requested.load(Ordering::SeqCst)
    }

    /// Evaluates CloseRequested with an honest restore-path guard:
    /// never hides the main window if tray_available is false.
    pub fn handle_window_close_request(&self) -> CloseAction {
        let action = evaluate_close_action(
            self.is_resident_enabled(),
            self.is_tray_available(),
            self.is_full_exit_requested(),
        );
        match action {
            CloseAction::HideToTray => {
                self.phase
                    .store(ResidentPhase::HiddenResident as u8, Ordering::SeqCst);
            }
            CloseAction::KeepVisibleTrayUnavailable => {
                self.phase
                    .store(ResidentPhase::Visible as u8, Ordering::SeqCst);
            }
            CloseAction::ExitNormally => {
                self.phase
                    .store(ResidentPhase::Draining as u8, Ordering::SeqCst);
            }
        }
        action
    }

    /// Returns true when closing the main window should hide it and keep the local worker alive.
    #[allow(dead_code)]
    pub fn should_hide_on_window_close(&self) -> bool {
        should_keep_alive_on_close(
            self.is_resident_enabled(),
            self.is_tray_available(),
            self.is_full_exit_requested(),
        )
    }

    /// Returns true when an automatic ExitRequested (e.g. after last window hidden) should be prevented.
    pub fn should_prevent_implicit_exit(&self) -> bool {
        should_keep_alive_on_close(
            self.is_resident_enabled(),
            self.is_tray_available(),
            self.is_full_exit_requested(),
        )
    }

    /// Acquires an exclusive single-instance lockfile to prevent duplicate resident workers.
    /// Returns `Ok(true)` if acquired cleanly, `Ok(false)` if another instance already holds it.
    #[allow(dead_code)]
    pub fn try_acquire_instance_lock(&self, lock_file: &Path, instance_id: &str) -> Result<bool, String> {
        if let Some(parent) = lock_file.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create lock dir: {}", e))?;
        }
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_file)
        {
            Ok(mut f) => {
                let payload = format!("pid={}\ninstance={}\n", std::process::id(), instance_id);
                let _ = f.write_all(payload.as_bytes());
                if let Ok(mut guard) = self.lock_path.lock() {
                    *guard = Some(lock_file.to_path_buf());
                }
                Ok(true)
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(format!("Failed to acquire instance lock: {}", e)),
        }
    }

    pub fn release_instance_lock(&self) {
        if let Ok(mut guard) = self.lock_path.lock() {
            if let Some(path) = guard.take() {
                let _ = fs::remove_file(path);
            }
        }
    }

    pub fn snapshot(&self) -> ResidentLifecycleSnapshot {
        let lock_held = self
            .lock_path
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        ResidentLifecycleSnapshot {
            phase: self.phase().as_str().to_string(),
            resident_enabled: self.is_resident_enabled(),
            tray_available: self.is_tray_available(),
            full_exit_requested: self.is_full_exit_requested(),
            instance_lock_held: lock_held,
        }
    }
}

pub fn evaluate_close_action(
    resident_enabled: bool,
    tray_available: bool,
    full_exit_requested: bool,
) -> CloseAction {
    if !resident_enabled || full_exit_requested {
        return CloseAction::ExitNormally;
    }
    if !tray_available {
        return CloseAction::KeepVisibleTrayUnavailable;
    }
    CloseAction::HideToTray
}

pub fn should_keep_alive_on_close(
    resident_enabled: bool,
    tray_available: bool,
    full_exit_requested: bool,
) -> bool {
    evaluate_close_action(resident_enabled, tray_available, full_exit_requested)
        == CloseAction::HideToTray
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mode_exits_normally_on_close() {
        let state = ResidentLifecycle::default();
        assert!(!state.is_resident_enabled());
        assert!(!state.is_tray_available());
        assert_eq!(state.phase(), ResidentPhase::Visible);
        assert!(!state.should_hide_on_window_close());
        assert!(!state.should_prevent_implicit_exit());
        assert_eq!(state.handle_window_close_request(), CloseAction::ExitNormally);
        assert_eq!(state.phase(), ResidentPhase::Draining);
    }

    #[test]
    fn opt_in_resident_mode_keeps_worker_alive_across_three_hide_cycles_until_full_exit() {
        let state = ResidentLifecycle::default();
        state.set_tray_available(true);
        state.set_resident_enabled(true);
        for _cycle in 0..3 {
            assert!(state.should_hide_on_window_close());
            assert!(state.should_prevent_implicit_exit());
            assert_eq!(state.handle_window_close_request(), CloseAction::HideToTray);
            assert_eq!(state.phase(), ResidentPhase::HiddenResident);
            state.restore_visible();
            assert_eq!(state.phase(), ResidentPhase::Visible);
        }
        state.request_full_exit();
        assert_eq!(state.phase(), ResidentPhase::Draining);
        assert!(!state.should_hide_on_window_close());
        assert!(!state.should_prevent_implicit_exit());
        state.mark_stopped();
        assert_eq!(state.phase(), ResidentPhase::Stopped);
    }

    #[test]
    fn tray_unavailable_refuses_hide_and_keeps_window_visible() {
        let state = ResidentLifecycle::default();
        state.set_resident_enabled(true);
        state.set_tray_available(false);
        assert!(!state.should_hide_on_window_close());
        assert_eq!(
            state.handle_window_close_request(),
            CloseAction::KeepVisibleTrayUnavailable
        );
        assert_eq!(state.phase(), ResidentPhase::Visible);
    }

    #[test]
    fn single_instance_lock_blocks_second_worker_until_full_exit_releases_it() {
        let dir = std::env::temp_dir().join(format!(
            "bitter-rust-lock-test-{}",
            std::process::id()
        ));
        let lock_file = dir.join("resident.lock");
        let _ = fs::remove_file(&lock_file);

        let first = ResidentLifecycle::default();
        let second = ResidentLifecycle::default();

        assert_eq!(first.try_acquire_instance_lock(&lock_file, "inst-1"), Ok(true));
        assert_eq!(second.try_acquire_instance_lock(&lock_file, "inst-2"), Ok(false));

        first.request_full_exit();
        first.mark_stopped();
        assert!(!lock_file.exists());

        // After Full Exit releases lock, a fresh launch can acquire it and enter recovery if needed
        assert_eq!(second.try_acquire_instance_lock(&lock_file, "inst-2"), Ok(true));
        second.enter_recovery();
        assert_eq!(second.phase(), ResidentPhase::Recovery);
        second.mark_stopped();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tray_registration_failure_keeps_tray_unavailable_and_blocks_hide() {
        let state = ResidentLifecycle::default();
        assert!(!state.is_resident_enabled());
        assert!(!state.record_tray_registration(false));
        assert!(!state.is_tray_available());
        state.set_resident_enabled(true);
        assert_eq!(
            state.handle_window_close_request(),
            CloseAction::KeepVisibleTrayUnavailable
        );
        assert_eq!(state.phase(), ResidentPhase::Visible);
    }

    #[test]
    fn tray_icon_lost_forces_visible_restore_and_disables_tray_hide() {
        let state = ResidentLifecycle::default();
        assert!(state.record_tray_registration(true));
        state.set_resident_enabled(true);
        assert_eq!(state.handle_window_close_request(), CloseAction::HideToTray);
        assert_eq!(state.phase(), ResidentPhase::HiddenResident);

        // If the OS tray icon is lost while hidden, caller must restore window and stop hiding
        assert!(state.handle_tray_icon_lost());
        assert!(!state.is_tray_available());
        assert_eq!(state.phase(), ResidentPhase::Visible);
        assert_eq!(
            state.handle_window_close_request(),
            CloseAction::KeepVisibleTrayUnavailable
        );
    }

    #[test]
    fn tray_menu_contract_has_open_status_and_full_exit() {
        let items = tray_menu_items();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0], (TRAY_MENU_OPEN_ID, "Open Bitter", true));
        assert_eq!(items[1], (TRAY_MENU_STATUS_ID, "Status: Active", false));
        assert_eq!(items[2], (TRAY_MENU_FULL_EXIT_ID, "Full Exit", true));
    }
}
