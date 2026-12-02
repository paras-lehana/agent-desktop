use super::*;
use crate::actionability::check_result::{fail, unknown};

#[test]
fn unknown_visibility_stays_unknown_without_the_opt_in() {
    let check = relax(
        unknown("visible", "live hidden state unavailable"),
        false,
        false,
    );

    assert_eq!(check.status, ActionabilityStatus::Unknown);
    assert_eq!(
        check.reason.as_deref(),
        Some("live hidden state unavailable")
    );
}

#[test]
fn opt_in_passes_unknown_visibility_for_semantic_actions() {
    let check = relax(
        unknown("visible", "live hidden state unavailable"),
        true,
        false,
    );

    assert_eq!(check.status, ActionabilityStatus::Pass);
    assert_eq!(
        check.reason.as_deref(),
        Some("live hidden state unavailable; allowed by --allow-unknown-visibility")
    );
}

#[test]
fn opt_in_never_passes_a_known_hidden_control() {
    let check = relax(fail("visible", "live hidden state is true"), true, false);

    assert_eq!(check.status, ActionabilityStatus::Fail);
}

#[test]
fn opt_in_keeps_unknown_when_the_action_uses_the_pointer() {
    let check = relax(unknown("visible", "bounds unavailable"), true, true);

    assert_eq!(check.status, ActionabilityStatus::Unknown);
}
