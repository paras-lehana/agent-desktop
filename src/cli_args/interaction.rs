use clap::Args;

#[derive(Args, Debug, Default)]
pub(crate) struct InteractionArgs {
    #[arg(
        long,
        global = true,
        help = "Prefer physical delivery for natural input commands and permit focus/cursor side effects. Default is strict headless semantic delivery."
    )]
    pub headed: bool,
    #[arg(
        long,
        global = true,
        help = "Fork addition: act on a control whose visibility the app does not report (semantic actions without a pointer only; a known hidden or offscreen control still fails). Also AGENT_DESKTOP_ALLOW_UNKNOWN_VISIBILITY=1."
    )]
    pub allow_unknown_visibility: bool,
}
