// The action vocabulary. A flow is { name, app, window, engines, params, actions: [ ...steps ] },
// like parse.lehana.in's scraper flows ({ actions: [{ action: "navigate" }, ...] }), but for desktop apps.
// The studio reads this catalog (GET /api/actions) to draw nodes and build forms.

export const ENGINES = ['agent-desktop', 'uia'];

// fields: what the step may carry besides the common ones. target = an element locator.
export const ACTIONS = {
  launch: {
    icon: '🚀', title: 'Launch app', group: 'window',
    fields: ['path', 'aumid', 'args', 'if_missing'],
    help: 'Start an app by exe path, or a Store/UWP app by its AUMID (shell:AppsFolder). if_missing: only when its window is not open.',
  },
  wait: {
    icon: '⏳', title: 'Wait', group: 'flow',
    fields: ['duration', 'until', 'target', 'timeout'],
    help: 'duration (ms), or until "window" (window title/app appears) or "element" (target appears).',
  },
  window: {
    icon: '🪟', title: 'Window', group: 'window',
    fields: ['op', 'x', 'y'],
    help: 'op: park (move off-screen), restore, minimize, close.',
  },
  select: {
    icon: '✅', title: 'Select', group: 'element',
    fields: ['target'],
    help: 'Select a list item, navigation entry, tab or radio button (SelectionItem), then verify it is selected.',
  },
  click: {
    icon: '🖱️', title: 'Click', group: 'element',
    fields: ['target'],
    help: 'Press a button (Invoke).',
  },
  fill: {
    icon: '✍️', title: 'Fill', group: 'element',
    fields: ['target', 'value'],
    help: 'Set the value of a text field.',
  },
  extract: {
    icon: '📄', title: 'Extract', group: 'element',
    fields: ['target', 'name', 'extract_type'],
    help: 'Read name, value or selected state into an output variable.',
  },
  assert: {
    icon: '🔎', title: 'Assert', group: 'element',
    fields: ['target', 'property', 'equals'],
    help: 'Check selected, enabled, exists, name or value against "equals" (default true); the run fails when it does not match.',
  },
  include: {
    icon: '🧩', title: 'Include flow', group: 'flow',
    fields: ['flow', 'params'],
    help: 'Run another flow here (a sub-flow), with its own params.',
  },
};

// Common step fields every action may carry.
export const COMMON_FIELDS = ['action', 'label', 'engine', 'timeout', 'optional', 'app', 'window'];

// Which engine can perform which action. The runner skips an engine that cannot.
export const SUPPORT = {
  'agent-desktop': new Set(['select', 'click', 'fill', 'extract', 'assert', 'wait']),
  uia: new Set(['launch', 'wait', 'window', 'select', 'click', 'fill', 'extract', 'assert']),
};

// Actions the runner performs itself (no engine).
export const NATIVE = new Set(['include']);

export const TARGET_KEYS = ['name', 'native_id', 'role', 'exact', 'text'];
export const WINDOW_OPS = ['park', 'restore', 'minimize', 'close'];
export const ASSERT_PROPERTIES = ['selected', 'enabled', 'exists', 'name', 'value'];
export const EXTRACT_TYPES = ['name', 'value', 'selected'];
