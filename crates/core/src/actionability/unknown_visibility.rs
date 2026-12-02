//! Fork addition (paras-lehana/agent-desktop): an opt-in to act on a control whose visibility the
//! platform cannot report.
//!
//! Some apps expose no hidden/offscreen state for a control (ASUS Armoury Crate's effect radio
//! buttons on Windows), so the strict visibility gate answers "unknown" and the action times out
//! as not actionable, even though the semantic call would work. When the caller opts in, an
//! "unknown" visibility result passes for actions delivered without a pointer (a semantic select,
//! click or set-value). A control that is known to be hidden or offscreen still fails, and pointer
//! actions still need real bounds.
//!
//! Off by default. Enabled by the global `--allow-unknown-visibility` flag, or for every process by
//! `AGENT_DESKTOP_ALLOW_UNKNOWN_VISIBILITY=1` (also reaches `agent-desktop mcp`).

use super::{check::ActionabilityCheck, check_result::pass, status::ActionabilityStatus};
use std::sync::atomic::{AtomicU8, Ordering};

/// Environment switch read once per process when no explicit choice was made.
pub const ALLOW_UNKNOWN_VISIBILITY_ENV: &str = "AGENT_DESKTOP_ALLOW_UNKNOWN_VISIBILITY";

// 0 = not decided yet (read the environment), 1 = off, 2 = on.
static STATE: AtomicU8 = AtomicU8::new(0);

/// Turns the opt-in on or off for this process (the CLI flag calls this before dispatch).
pub fn set_allow_unknown_visibility(allow: bool) {
    STATE.store(if allow { 2 } else { 1 }, Ordering::Relaxed);
}

/// Whether actions may proceed when visibility is unknown.
pub fn allow_unknown_visibility() -> bool {
    match STATE.load(Ordering::Relaxed) {
        2 => true,
        1 => false,
        _ => {
            let on = std::env::var(ALLOW_UNKNOWN_VISIBILITY_ENV)
                .is_ok_and(|value| matches!(value.trim(), "1" | "true" | "yes"));
            set_allow_unknown_visibility(on);
            on
        }
    }
}

/// Turns an "unknown" visibility check into a pass with an explanatory reason, only when allowed
/// and only for actions delivered without a pointer (semantic select/click/set-value...). Every
/// other result is returned as is.
pub(super) fn relax(
    check: ActionabilityCheck,
    allow: bool,
    needs_pointer: bool,
) -> ActionabilityCheck {
    if !allow || needs_pointer || check.status != ActionabilityStatus::Unknown {
        return check;
    }
    let reason = format!(
        "{}; allowed by --allow-unknown-visibility",
        check.reason.as_deref().unwrap_or("visibility unknown")
    );
    let mut passed = pass(check.check);
    passed.reason = Some(reason);
    passed
}

#[cfg(test)]
#[path = "unknown_visibility_tests.rs"]
mod tests;
