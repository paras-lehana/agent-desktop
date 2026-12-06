# Desktop Flows

Describe a desktop task as a JSON array of actions, run it with
[agent-desktop](../README.md) first and Windows UI Automation (UIA) as the fallback, and watch every step
in a local, n8n-style studio.

Part of the [paras-lehana/agent-desktop](https://github.com/paras-lehana/agent-desktop) fork. The fork
also adds `--allow-unknown-visibility` to agent-desktop (see [Engine patch](#engine-patch)).

```
            flow.json  (a top-level "actions" array, one object per step)
                │
         desktop-flow run / studio
                │
   for each step: try engines in order ──► agent-desktop (accessibility tree CLI)
                │                      └─► uia (direct UI Automation, PowerShell host)
                ▼
         run record (every attempt, engine, time) ──► studio · Screen Off log · runs/*.json
```

## Why

- **One description, two engines.** A step says *what* to do ("select the Aura Effects tab"). The runner
  decides *how*: agent-desktop first, then direct UI Automation if agent-desktop cannot. Fallbacks are
  recorded, never hidden.
- **Same JSON idea as parse.lehana.in.** Its scraper flows are `{"actions": [{"action": "navigate"}, …]}`;
  these are `{"actions": [{"action": "select", "target": {…}}, …]}` for desktop apps.
- **See what happened.** Each run is stored as JSON and drawn as a chain of nodes: which engine did each
  step, how long it took, what failed and why.

## Install

Requirements: Windows 10/11, Node.js 20+, and for the agent-desktop engine the fork's patched binary.

```powershell
git clone https://github.com/paras-lehana/agent-desktop.git C:\Code\agent-desktop
cd C:\Code\agent-desktop
cargo build --release -p agent-desktop          # needs Rust (rust-toolchain.toml pins 1.89) + VS Build Tools C++
cd desktop-flows
copy config.example.json config.json             # then edit paths (below)
node bin\desktop-flow.js engines                 # both engines should report "available": true
npm test                                         # offline tests, no desktop actions
```

No npm packages are needed (Node built-ins only). The UIA engine is PowerShell 5.1, which ships with Windows.

## Configure (`config.json`)

| Key | Meaning | Default |
|---|---|---|
| `port` | Studio port (127.0.0.1 only) | `4790` |
| `flowsDir` | Folder of `<name>.json` flows | `flows` |
| `runsDir` | Run records, one JSON per run | `~/.desktop-flows/runs` |
| `engines` | Default engine order | `["agent-desktop","uia"]` |
| `agentDesktop.binary` | agent-desktop executable | `../target/release/agent-desktop.exe` |
| `agentDesktop.allowUnknownVisibility` | Pass `--allow-unknown-visibility` (patched build only; detected automatically) | `true` |
| `agentDesktop.callTimeoutMs` | Limit per agent-desktop call | `20000` |
| `uia.powershell` | PowerShell used by the UIA host | `powershell.exe` |
| `screenOff.settingsPath` | Screen Off `settings.ini`, so the studio can switch its engines | empty (off) |

Environment overrides: `DESKTOP_FLOWS_PORT`, `DESKTOP_FLOWS_ENGINES`, `DESKTOP_FLOWS_AGENT_DESKTOP`,
`DESKTOP_FLOWS_RUNS_DIR`.

## Use

```powershell
.\Open-Studio.ps1                                               # start the studio hidden if needed and open it (-Stop, -NoBrowser)
node bin\desktop-flow.js serve                                  # studio at http://127.0.0.1:4790/
node bin\desktop-flow.js run calculator-demo                    # run by name (flowsDir) or path to a .json
node bin\desktop-flow.js run armoury-restore --param effect_id=RainbowBtn
node bin\desktop-flow.js run armoury-dark --engines uia --json  # force an engine order, print the run record
node bin\desktop-flow.js validate my-flow.json                  # list every problem
node bin\desktop-flow.js list | engines
```

`run` exits 0 when the flow passed and 1 when it failed. `--source` labels the run (Screen Off uses `screen-off`).

### The studio

- **Left:** flows and the run history (filter by studio, cli or screen-off).
- **Centre:** the flow as a chain of nodes from a Start node. During a run each node turns blue (running),
  green ✓ (ok), amber ↺ (ok after fallback) or red ✕ (failed); later steps grey out. Included sub-flows
  show their own steps inside the node.
- **Right:** the selected node's settings (action, target, engine order, timeout, "if it fails"), its last
  attempts with each engine's error or details, and a JSON tab for the whole flow.
- **Top:** engine status (agent-desktop version and whether it is the patched build) and the engine order
  Screen Off uses for Armoury Crate.

## Flow format

```json
{
  "name": "armoury-select-effect",
  "description": "Inside an open Armoury Crate window: select one effect.",
  "app": "ArmouryCrate.exe",
  "window": "Armoury Crate",
  "engines": ["agent-desktop", "uia"],
  "params": { "effect_id": "DarkBtn" },
  "actions": [
    { "action": "select", "label": "Lighting & Aura Sync", "target": { "name": "Lighting & Aura Sync" }, "timeout": 40000 },
    { "action": "select", "target": { "name": "Aura Effects" } },
    { "action": "select", "target": { "native_id": "{{effect_id}}" } },
    { "action": "assert", "target": { "native_id": "{{effect_id}}" }, "property": "selected", "equals": true }
  ]
}
```

- `app` is the process name agent-desktop uses (`list-windows` shows it); `window` is the title the UIA engine
  uses. Steps inherit both.
- `{{name}}` is filled from `params` (flow defaults, then `--param`) and from earlier `extract` steps. A
  missing value fails the step; it never becomes an empty string.
- `target`: `name`, `native_id` (UIA AutomationId), `role` (`button`, `radiobutton`, `option`, `tab`,
  `checkbox`, `textfield`, `statictext`, `menuitem`, `combobox`), `exact` (default true; false = contains),
  `text` (contains).

### Actions

| Action | Fields | Engines |
|---|---|---|
| `launch` | `aumid` (Store app) or `path`, `args`, `if_missing` | uia |
| `wait` | `duration` (ms) · or `until: "window"` · or `until: "element"` + `target` | runner · both |
| `window` | `op`: `park` (off-screen), `restore`, `minimize`, `close` | uia |
| `select` | `target` — list item, navigation entry, tab, radio button; verified selected | both |
| `click` | `target` — press a button | both |
| `fill` | `target`, `value` | both |
| `extract` | `target`, `name` (output variable), `extract_type`: `name` · `value` · `selected` | both |
| `assert` | `target`, `property`: `selected` · `enabled` · `exists` · `name` · `value`, `equals` (default true) | both |
| `include` | `flow`, `params` — run another flow here | runner |

Every step may also set `label`, `engine` (`"uia"`, `"agent-desktop"` or an order such as
`"uia,agent-desktop"`), `timeout` (ms) and `optional: true` (a failure does not stop the flow).

### Engines and fallback

Order: the step's `engine` → the caller's `--engines` → the flow's `engines` → `config.engines`. An engine
that cannot do an action is skipped (agent-desktop has no `launch` or `window`). When an engine fails, the
next one tries; the run record keeps both attempts. An `assert` whose value is wrong fails at once — that
is the app's state, not an engine fault, so no second engine is asked.

| | agent-desktop | uia (current method) |
|---|---|---|
| How | one CLI process per call: `find` → `select`/`click`/`set-value`/`is` | one long-running PowerShell host, `System.Windows.Automation` |
| Per step (measured) | 1.8–7 s on Armoury Crate, 0.8–2 s on Calculator | 0.04–0.6 s (first call starts the host, ~2–8 s) |
| Checks | refuses unclear targets (`AMBIGUOUS_TARGET`), verifies actions | verifies `select` and `fill` |
| Good for | apps you are exploring, agents, clear errors | speed, known controls |

## Engine patch

agent-desktop checks that a control is visible before acting. Armoury Crate's effect buttons report no
hidden/offscreen state, so stock 1.3.1 answers "visibility unknown" and refuses (`TIMEOUT
actionability_timeout`). The fork adds an opt-in:

```
agent-desktop select '@s…:e1' "Dark (Off)" --allow-unknown-visibility
AGENT_DESKTOP_ALLOW_UNKNOWN_VISIBILITY=1      # same, for every process (also agent-desktop mcp)
```

It turns *unknown* visibility into a pass only for actions delivered without a pointer (semantic select,
click, set-value). A control known to be hidden or offscreen still fails, and pointer actions still need
real bounds. Code: `crates/core/src/actionability/unknown_visibility.rs` (+ tests); `desktop-flow` passes the
flag only when the binary supports it.

## Screen Off integration

[Screen Off](https://github.com/paras-lehana/screen-off) 1.22 reads two settings in `[Aura]`:

```ini
Engines=agent-desktop,uia
FlowsCli=C:\Code\agent-desktop\desktop-flows\bin\desktop-flow.js
```

Its Armoury Crate worker keeps its own window handling (open, park off-screen, empty-window recovery, close)
and runs `armoury-select-effect` for the effect itself, with `--source screen-off`. If the flow cannot run or
fails, the worker falls back to its built-in UI Automation path. The studio's "Screen Off uses" menu writes
`Engines`; the next lighting change uses it, with no restart.

## Security

The studio listens on 127.0.0.1 only and refuses other `Host` headers. Every request that changes something
must carry `X-Desktop-Flows: 1`, which a web page on another site cannot send without a CORS preflight (never
allowed), so a website cannot start flows on your PC. Flows can launch programs and press buttons: only run
flows you trust.

## Tests

```powershell
npm test               # 17 offline tests: runner fallback, order, templating, include, validation, API, settings.ini
cargo test -p agent-desktop-core --lib unknown_visibility    # the engine patch (4 tests)
```

Live checks run on the owner's PC (2026-12-02), see [CHANGELOG.md](CHANGELOG.md).

## Bundled flows

| Flow | What it does |
|---|---|
| `calculator-demo` | Safe demo: Calculator, 1 + 2, checks "Display is 3", closes |
| `armoury-select-effect` | Inside an open Armoury Crate: Lighting & Aura Sync → Aura Effects → `{{effect_id}}`, verified |
| `armoury-dark` | Open Armoury Crate off-screen, select Dark (Off), close |
| `armoury-restore` | Same with `effect_id` (default `BreathBtn`) |

Armoury Crate effect ids: `StaticBtn`, `BreathBtn`, `StrobingBtn`, `ColorCycleBtn`, `RainbowBtn`, `DarkBtn`.
