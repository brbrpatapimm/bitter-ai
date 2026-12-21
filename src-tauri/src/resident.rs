use std::sync::atomic::{AtomicBool, Ordering};

/// Opt-in resident worker lifecycle state for the desktop shell.
/// Defaults to `false` (legacy close-exits behavior) until explicitly enabled by the user.
pub struct ResidentLifecycle {
    resident_enabled: AtomicBool,
    full_exit_requested: AtomicBool,
}

impl Default for ResidentLifecycle {
    fn default() -> Self {
        Self {
            resident_enabled: AtomicBool::new(false),
            full_exit_requested: AtomicBool::new(false),
        }
    }
}

impl ResidentLifecycle {
    pub fn set_resident_enabled(&self, enabled: bool) {
        self.resident_enabled.store(enabled, Ordering::SeqCst);
        if enabled {
            self.full_exit_requested.store(false, Ordering::SeqCst);
        }
    }

    pub fn is_resident_enabled(&self) -> bool {
        self.resident_enabled.load(Ordering::SeqCst)
    }

    pub fn request_full_exit(&self) {
        self.full_exit_requested.store(true, Ordering::SeqCst);
    }

    pub fn is_full_exit_requested(&self) -> bool {
        self.full_exit_requested.load(Ordering::SeqCst)
    }

    /// Returns true when closing the main window should hide it and keep the local worker alive.
    pub fn should_hide_on_window_close(&self) -> bool {
        should_keep_alive_on_close(self.is_resident_enabled(), self.is_full_exit_requested())
    }

    /// Returns true when an automatic ExitRequested (e.g. after last window hidden) should be prevented.
    pub fn should_prevent_implicit_exit(&self) -> bool {
        should_keep_alive_on_close(self.is_resident_enabled(), self.is_full_exit_requested())
    }
}

pub fn should_keep_alive_on_close(resident_enabled: bool, full_exit_requested: bool) -> bool {
    resident_enabled && !full_exit_requested
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mode_exits_normally_on_close() {
        let state = ResidentLifecycle::default();
        assert!(!state.is_resident_enabled());
        assert!(!state.should_hide_on_window_close());
        assert!(!state.should_prevent_implicit_exit());
    }

    #[test]
    fn opt_in_resident_mode_keeps_worker_alive_across_three_hide_cycles_until_full_exit() {
        let state = ResidentLifecycle::default();
        state.set_resident_enabled(true);
        for _cycle in 0..3 {
            assert!(state.should_hide_on_window_close());
            assert!(state.should_prevent_implicit_exit());
        }
        state.request_full_exit();
        assert!(!state.should_hide_on_window_close());
        assert!(!state.should_prevent_implicit_exit());
    }
}
