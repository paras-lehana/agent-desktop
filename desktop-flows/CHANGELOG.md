# Changelog — desktop-flows

## 0.1.1 — 7 December 2026
- `Open-Studio.ps1`: starts the studio server hidden when it is not running and opens the page; `-NoBrowser`,
  `-Stop`. Screen Off's `Install-Shortcuts.ps1` points its "Desktop Flows Studio" shortcut here.

## 0.1.0 — 2 December 2026
- First version: JSON action flows (`launch`, `wait`, `window`, `select`, `click`, `fill`, `extract`,
  `assert`, `include`), params and `{{placeholders}}`, per-step engine order with fallback
  (agent-desktop → direct UI Automation), run records, CLI (`run`, `validate`, `list`, `engines`, `serve`)
  and a local n8n-style studio (live node states, run history, node editor, JSON tab, Screen Off engine
  switch).
- Engine patch in the fork: `--allow-unknown-visibility` / `AGENT_DESKTOP_ALLOW_UNKNOWN_VISIBILITY`.
- Verified on Windows 11 build 26300 (owner's PC):
  - `calculator-demo`: PASS with `uia` only (15.1 s) and with agent-desktop first (15.3 s, every click by
    agent-desktop); from the studio 15.4 s. One studio run failed because Calculator itself exited during
    the run (both engines then reported the window missing); not reproduced in the next three runs.
  - `armoury-dark` / `armoury-restore` with stock-behaviour flag handling (before the pointer fix): PASS,
    4 of 6 selections needed the UIA fallback (`visible: live hidden state unavailable`, one
    `AMBIGUOUS_TARGET`).
  - After the fix (relax only when the action uses no pointer): PASS 20.8 s / 22.7 s, all 8 selections and
    checks by agent-desktop, no fallback.
  - Screen Off 1.22 worker, lighting only: Dark 19.0 s and restore 11.4 s, every step by agent-desktop;
    with agent-desktop made unavailable, every step fell back to UIA (Dark 10.1 s, restore 3.5 s).
