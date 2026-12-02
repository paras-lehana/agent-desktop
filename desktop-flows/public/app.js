// Desktop Flows studio: flows as an n8n-like chain of nodes, live runs, run history, engine choice.
// Plain DOM (no framework). Text is always set with textContent, never parsed as HTML.

const ENGINE_CHOICES = [
  ['', 'inherit (flow order)'],
  ['agent-desktop,uia', 'agent-desktop → current'],
  ['uia,agent-desktop', 'current → agent-desktop'],
  ['agent-desktop', 'agent-desktop only'],
  ['uia', 'current only'],
];
const ENGINE_LABEL = { 'agent-desktop': 'agent-desktop', uia: 'current (UIA)', runner: 'runner' };

const state = {
  catalog: null,
  flows: [],
  flow: null,          // working copy
  savedJson: '',       // to know if there are unsaved changes
  selected: -1,        // -1 = trigger / flow settings
  results: {},         // step key -> step record (from a live run or an opened run)
  running: false,
  runId: null,
  viewingRun: null,
  inspectorTab: 'step',
};

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(path, options = {}) {
  const init = { ...options, headers: { ...(options.headers || {}) } };
  if (init.method && init.method !== 'GET') {
    init.headers['X-Desktop-Flows'] = '1';
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || (body.problems || []).join('; ') || res.statusText), { body, status: res.status });
  return body;
}

function log(text, cls = '') {
  const line = h('div', { class: cls }, `${new Date().toLocaleTimeString()}  ${text}`);
  $('console').append(line);
  $('console').scrollTop = $('console').scrollHeight;
}

// ---------- header: engines + Screen Off ----------
async function loadEngines() {
  const box = $('engine-chips');
  box.replaceChildren(h('span', { class: 'chip' }, 'checking engines…'));
  try {
    const { engines } = await api('/api/engines');
    box.replaceChildren(...Object.entries(engines).map(([name, s]) => {
      const bits = [ENGINE_LABEL[name] || name];
      if (s.version) bits.push(`v${s.version}`);
      if (name === 'agent-desktop' && s.available) bits.push(s.patched ? 'patched' : 'stock');
      return h('span', { class: `chip ${s.available ? 'ok' : 'bad'}`, title: s.reason || s.binary || '' }, h('span', { class: 'dot' }), bits.join(' · '));
    }));
  } catch (err) {
    box.replaceChildren(h('span', { class: 'chip bad' }, h('span', { class: 'dot' }), err.message));
  }
}

async function loadScreenOff() {
  const select = $('screenoff-engines');
  const stateEl = $('screenoff-state');
  try {
    const so = await api('/api/screen-off');
    if (!so.configured) { select.disabled = true; stateEl.textContent = so.reason; return; }
    select.disabled = false;
    if (![...select.options].some((o) => o.value === so.engines)) select.append(h('option', { value: so.engines }, so.engines));
    select.value = so.engines;
    stateEl.textContent = so.flows_cli ? '' : '(flows CLI not set: current method only)';
  } catch (err) {
    select.disabled = true;
    stateEl.textContent = err.message;
  }
}

$('screenoff-engines').addEventListener('change', async (e) => {
  try {
    const so = await api('/api/screen-off', { method: 'PUT', body: JSON.stringify({ engines: e.target.value }) });
    log(`Screen Off engine order set to ${so.engines} (used from its next lighting change)`, 'ok');
  } catch (err) {
    log(`Could not change Screen Off: ${err.message}`, 'fail');
    loadScreenOff();
  }
});

// ---------- flows + runs lists ----------
async function loadFlows() {
  const { flows } = await api('/api/flows');
  state.flows = flows;
  $('flows').replaceChildren(...flows.map((f) => h('li', {},
    h('button', { class: state.flow?.name === f.name ? 'active' : '', onclick: () => openFlow(f.name) },
      h('span', {}, f.name, f.problems ? h('span', { class: 'badge fail' }, 'invalid') : null),
      h('span', { class: 'sub' }, `${f.steps} steps${f.app ? ` · ${f.app}` : ''}`)))));
}

async function loadRuns() {
  const source = $('run-filter').value;
  const { runs } = await api(`/api/runs?limit=40${source ? `&source=${source}` : ''}`);
  $('runs').replaceChildren(...runs.map((r) => h('li', {},
    h('button', { class: state.viewingRun === r.id ? 'active' : '', onclick: () => openRun(r.id) },
      h('span', {}, h('span', { class: `badge ${r.ok ? 'ok' : 'fail'}` }, r.ok ? 'ok' : 'failed'), r.flow),
      h('span', { class: 'sub' }, `${new Date(r.started_at).toLocaleString()} · ${(r.ms / 1000).toFixed(1)} s · ${r.source}`,
        r.fallbacks ? h('span', { class: 'badge warn' }, `${r.fallbacks} fallback`) : null)))));
}
$('run-filter').addEventListener('change', loadRuns);

async function openFlow(name, { keepResults = false } = {}) {
  if (dirty() && !keepResults && !confirmDiscard()) return;
  const { flow } = await api(`/api/flows/${name}`);
  setFlow(flow);
  if (!keepResults) { state.results = {}; state.viewingRun = null; }
  renderAll();
}

function setFlow(flow) {
  state.flow = structuredClone(flow);
  state.savedJson = JSON.stringify(flow);
  state.selected = -1;
}

function dirty() { return state.flow && JSON.stringify(state.flow) !== state.savedJson; }
// No window.confirm(): a modal would block the page. Unsaved edits are flagged in the toolbar instead.
function confirmDiscard() { log('You have unsaved changes; save or click again to discard.', 'warn'); state.savedJson = JSON.stringify(state.flow); return false; }

async function openRun(id) {
  const { run } = await api(`/api/runs/${id}`);
  state.viewingRun = id;
  try { await openFlow(run.flow, { keepResults: true }); } catch { log(`Flow "${run.flow}" no longer exists`, 'warn'); }
  state.results = Object.fromEntries(run.steps.map((s) => [s.key, s]));
  log(`Opened run ${run.id}: ${run.ok ? 'passed' : `failed — ${run.error}`} in ${(run.ms / 1000).toFixed(1)} s (${run.source})`, run.ok ? 'ok' : 'fail');
  renderAll();
  loadRuns();
}

$('new-flow').addEventListener('click', () => {
  setFlow({ name: 'new-flow', engines: ['agent-desktop', 'uia'], actions: [{ action: 'wait', label: 'First step', duration: 500 }] });
  state.savedJson = '';
  state.results = {};
  renderAll();
});

// ---------- toolbar ----------
function renderToolbar() {
  const bar = $('toolbar');
  const f = state.flow;
  if (!f) { bar.replaceChildren(h('span', { class: 'desc' }, 'No flow open')); return; }
  const params = Object.entries(f.params || {});
  // replaceChildren() would print a null argument as the text "null", so empty slots are filtered out.
  bar.replaceChildren(...[
    h('span', { class: 'title' }, f.name, dirty() ? ' •' : ''),
    h('label', { style: 'margin:0' }, 'Engines ',
      engineSelect((f.engines || []).join(','), (v) => { f.engines = v ? v.split(',') : undefined; renderAll(); }, false)),
    params.length ? h('span', { class: 'params' }, ...params.map(([k, v]) => h('label', { style: 'margin:0' }, `${k} `,
      h('input', { id: `param-${k}`, value: v, 'aria-label': `param ${k}` })))) : null,
    h('span', { class: 'spacer' }),
    h('button', { onclick: validate }, 'Validate'),
    h('button', { onclick: save }, 'Save'),
    h('button', { class: 'primary', id: 'run-btn', disabled: state.running, onclick: runCurrent }, state.running ? 'Running…' : '▶ Run'),
    f.description ? h('span', { class: 'desc' }, f.description) : null,
  ].filter(Boolean));
}

function engineSelect(value, onchange, allowInherit = true) {
  const choices = allowInherit ? ENGINE_CHOICES : ENGINE_CHOICES.filter(([v]) => v);
  const sel = h('select', { onchange: (e) => onchange(e.target.value), 'aria-label': 'engine order' },
    ...choices.map(([v, t]) => h('option', { value: v }, t)));
  if (value && !choices.some(([v]) => v === value)) sel.append(h('option', { value }, value));
  sel.value = value || '';
  return sel;
}

async function validate() {
  const { problems } = await api('/api/validate', { method: 'POST', body: JSON.stringify(state.flow) });
  if (!problems.length) log('Flow is valid', 'ok');
  for (const p of problems) log(p, 'fail');
  return problems;
}

async function save() {
  try {
    await api(`/api/flows/${state.flow.name}`, { method: 'PUT', body: JSON.stringify(state.flow) });
    state.savedJson = JSON.stringify(state.flow);
    log(`Saved ${state.flow.name}`, 'ok');
    await loadFlows();
    renderToolbar();
  } catch (err) {
    for (const p of err.body?.problems || [err.message]) log(p, 'fail');
  }
}

// ---------- running ----------
async function runCurrent() {
  if (state.running) return;
  const params = {};
  for (const k of Object.keys(state.flow.params || {})) params[k] = $(`param-${k}`)?.value;
  if (dirty()) log('Running the edited (unsaved) version', 'warn');
  state.results = {};
  state.viewingRun = null;
  state.running = true;
  renderAll();
  try {
    const { run_id } = await api(`/api/flows/${state.flow.name}/run`, { method: 'POST', body: JSON.stringify({ flow: state.flow, params }) });
    state.runId = run_id;
    log(`Run ${run_id} started`);
    const es = new EventSource(`/api/runs/${run_id}/events`);
    es.onmessage = (msg) => onEvent(JSON.parse(msg.data), es);
    es.onerror = () => { es.close(); if (state.running) { state.running = false; renderAll(); } };
  } catch (err) {
    state.running = false;
    log(`Could not start: ${err.message}`, 'fail');
    renderAll();
  }
}

function onEvent(e, es) {
  if (e.type === 'step-start') {
    state.results[e.step.key] = { ...e.step, running: true, attempts: [] };
    log(`${e.step.key} ${e.step.action} ${e.step.label || ''} …`);
  } else if (e.type === 'attempt') {
    const r = state.results[e.key];
    if (r) r.attempts.push(e.attempt);
    const a = e.attempt;
    log(`   ${a.engine}: ${a.ok ? 'ok' : `failed — ${a.error}`} (${a.ms} ms)`, a.ok ? '' : 'warn');
  } else if (e.type === 'step-end' || e.type === 'step-skip') {
    state.results[e.step.key] = e.step;
    const s = e.step;
    if (e.type === 'step-end') log(`${s.key} ${s.ok ? (s.fallback ? 'ok after fallback' : 'ok') : `FAILED — ${s.error}`} via ${s.engine || '-'} in ${s.ms} ms`, s.ok ? (s.fallback ? 'warn' : 'ok') : 'fail');
  } else if (e.type === 'run-end') {
    const r = e.run;
    for (const s of r.steps) state.results[s.key] = s;
    log(`Run ${r.ok ? 'passed' : `failed: ${r.error}`} in ${(r.ms / 1000).toFixed(1)} s`, r.ok ? 'ok' : 'fail');
    state.running = false;
    state.viewingRun = r.id;
    es?.close();
    loadRuns();
  }
  renderCanvas();
  renderToolbar();
  if (state.selected >= 0) renderInspector();
}

// ---------- canvas ----------
function stepStatus(key) {
  const r = state.results[key];
  if (!r) return '';
  if (r.running) return 'running';
  if (r.skipped) return 'skipped';
  if (!r.ok) return r.optional ? 'fallback' : 'fail';
  return r.fallback ? 'fallback' : 'ok';
}
const STATUS_MARK = { running: '…', ok: '✓', fallback: '↺', fail: '✕', skipped: '' };

function targetText(step) {
  const t = step.target;
  if (step.action === 'launch') return step.aumid || step.path;
  if (step.action === 'window') return step.op;
  if (step.action === 'include') return `→ ${step.flow}`;
  if (step.action === 'wait') return step.until ? `until ${step.until}` : `${step.duration} ms`;
  if (!t) return '';
  return [t.name && `"${t.name}"`, t.native_id && `#${t.native_id}`, t.role && `[${t.role}]`].filter(Boolean).join(' ');
}

function renderCanvas() {
  const canvas = $('canvas');
  const f = state.flow;
  if (!f) { canvas.replaceChildren(h('div', { class: 'empty' }, 'Pick a flow on the left.')); return; }
  const lane = h('div', { class: 'lane' });
  const trigger = h('div', { class: `node trigger ${state.selected === -1 ? 'selected' : ''}`, tabindex: 0, role: 'button', 'aria-label': 'Flow settings',
    onclick: () => select(-1), onkeydown: (e) => e.key === 'Enter' && select(-1) },
    h('div', { class: 'head' }, h('span', { class: 'icon' }, '▶'), h('span', { class: 'kind' }, 'Start')),
    h('div', { class: 'target' }, f.app || f.window || 'no app'),
    h('div', { class: 'engine' }, (f.engines || ['default']).map((e) => ENGINE_LABEL[e] || e).join(' → ')));
  lane.append(trigger);
  f.actions.forEach((step, i) => {
    const key = String(i + 1);
    const spec = state.catalog.actions[step.action] || { icon: '?', title: step.action };
    const status = stepStatus(key);
    const result = state.results[key];
    const engine = result?.engine ? `${ENGINE_LABEL[result.engine] || result.engine}${result.fallback ? ' (fallback)' : ''}` : (step.engine ? `${step.engine}` : '');
    const subs = step.action === 'include'
      ? Object.values(state.results).filter((r) => r.key?.startsWith(`${key}.`))
      : [];
    const node = h('div', { class: `node ${status} ${state.selected === i ? 'selected' : ''}`, tabindex: 0, role: 'button',
      'aria-label': `Step ${i + 1}: ${spec.title} ${step.label || ''}`,
      onclick: () => select(i), onkeydown: (e) => e.key === 'Enter' && select(i) },
      h('span', { class: 'status' }, STATUS_MARK[status] || ''),
      h('div', { class: 'head' }, h('span', { class: 'num' }, i + 1), h('span', { class: 'icon' }, spec.icon), h('span', { class: 'kind' }, spec.title)),
      step.label ? h('div', { class: 'label' }, step.label) : null,
      h('div', { class: 'target' }, targetText(step) || ''),
      subs.length ? h('ul', { class: 'sublist' }, ...subs.map((s) => h('li', { class: stepStatus(s.key) },
        h('span', {}, `${s.key} ${s.label || s.action}`), h('span', {}, s.ms ? `${s.ms} ms` : '')))) : null,
      h('div', { class: 'foot' },
        h('span', { class: 'engine' }, engine),
        h('span', { class: 'ms' }, result?.ms ? `${result.ms} ms` : '')),
      h('button', { class: 'add small', title: 'Add a step after this one', 'aria-label': `Add a step after step ${i + 1}`,
        onclick: (e) => { e.stopPropagation(); addStep(i + 1); } }, '+'));
    lane.append(node);
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'edges');
  canvas.replaceChildren(svg, lane);
  requestAnimationFrame(() => drawEdges(svg, lane));
  const runningNode = lane.querySelector('.node.running');
  runningNode?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
}

function drawEdges(svg, lane) {
  const nodes = [...lane.children];
  svg.replaceChildren();
  svg.setAttribute('width', lane.scrollWidth);
  svg.setAttribute('height', lane.scrollHeight);
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i]; const b = nodes[i + 1];
    const x1 = a.offsetLeft + a.offsetWidth; const y1 = a.offsetTop + 34;
    const x2 = b.offsetLeft; const y2 = b.offsetTop + 34;
    const mid = (x1 + x2) / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`);
    const done = i === 0 ? Object.keys(state.results).length > 0 : ['ok', 'fallback'].includes(stepStatus(String(i)));
    if (done) path.setAttribute('class', 'done');
    svg.append(path);
  }
}

function select(i) {
  state.selected = i;
  state.inspectorTab = 'step';
  renderCanvas();
  renderInspector();
}

function addStep(at) {
  state.flow.actions.splice(at, 0, { action: 'click', label: '', target: { name: '' } });
  state.selected = at;
  renderAll();
}

// ---------- inspector ----------
function field(labelText, input) { return h('div', {}, h('label', {}, labelText), input); }
function text(value, onchange, attrs = {}) { return h('input', { value: value ?? '', oninput: (e) => onchange(e.target.value), ...attrs }); }
function choose(value, options, onchange) {
  const sel = h('select', { onchange: (e) => onchange(e.target.value) }, ...options.map((o) => h('option', { value: o }, o || '—')));
  sel.value = value ?? '';
  return sel;
}
function setOrDelete(obj, key, value) { if (value === '' || value === undefined) delete obj[key]; else obj[key] = value; }

function renderInspector() {
  const box = $('inspector');
  const f = state.flow;
  if (!f) { box.replaceChildren(h('div', { class: 'empty' }, 'Open a flow.')); return; }
  const tabs = h('div', { class: 'tabs' },
    h('button', { class: state.inspectorTab === 'step' ? 'active' : '', onclick: () => { state.inspectorTab = 'step'; renderInspector(); } }, state.selected < 0 ? 'Flow' : `Step ${state.selected + 1}`),
    h('button', { class: state.inspectorTab === 'json' ? 'active' : '', onclick: () => { state.inspectorTab = 'json'; renderInspector(); } }, 'JSON'));
  if (state.inspectorTab === 'json') { box.replaceChildren(tabs, jsonEditor()); return; }
  box.replaceChildren(tabs, state.selected < 0 ? flowSettings(f) : stepEditor(f, state.selected));
}

function changed() { renderCanvas(); renderToolbar(); }

function flowSettings(f) {
  const paramsBox = h('textarea', { rows: 4, oninput: (e) => {
    try { f.params = e.target.value.trim() ? JSON.parse(e.target.value) : undefined; e.target.style.borderColor = ''; changed(); }
    catch { e.target.style.borderColor = 'var(--fail)'; }
  } }, f.params ? JSON.stringify(f.params, null, 2) : '');
  return h('div', {},
    h('h2', {}, 'Flow settings'),
    field('Name (also the file name)', text(f.name, (v) => { f.name = v.trim(); changed(); })),
    field('Description', text(f.description, (v) => { setOrDelete(f, 'description', v); changed(); })),
    h('div', { class: 'row' },
      field('App (process, for agent-desktop)', text(f.app, (v) => { setOrDelete(f, 'app', v); changed(); }, { placeholder: 'ArmouryCrate.exe' })),
      field('Window title (for the current method)', text(f.window, (v) => { setOrDelete(f, 'window', v); changed(); }, { placeholder: 'Armoury Crate' }))),
    field('Engine order', engineSelect((f.engines || []).join(','), (v) => { f.engines = v ? v.split(',') : undefined; changed(); }, false)),
    field('Default params (JSON)', paramsBox),
    h('p', { class: 'help' }, 'Use {{param}} in any step. Steps inherit the app, window and engine order from here.'));
}

function stepEditor(f, i) {
  const step = f.actions[i];
  const cat = state.catalog;
  const spec = cat.actions[step.action] || {};
  const fields = spec.fields || [];
  const parts = [
    h('h2', {}, `${spec.icon || ''} ${spec.title || step.action}`),
    h('p', { class: 'help' }, spec.help || ''),
    field('Action', choose(step.action, Object.keys(cat.actions), (v) => {
      f.actions[i] = { action: v, label: step.label || '' };
      if ((cat.actions[v].fields || []).includes('target')) f.actions[i].target = { name: '' };
      renderAll();
    })),
    field('Label', text(step.label, (v) => { setOrDelete(step, 'label', v); changed(); })),
  ];
  const needsTarget = fields.includes('target') && (step.action !== 'wait' || step.until === 'element');
  if (needsTarget) {
    step.target = step.target || {};
    const t = step.target;
    parts.push(h('div', { class: 'row' },
      field('Name', text(t.name, (v) => { setOrDelete(t, 'name', v); changed(); })),
      field('Native id (AutomationId)', text(t.native_id, (v) => { setOrDelete(t, 'native_id', v); changed(); }))),
    h('div', { class: 'row' },
      field('Role', choose(t.role, ['', 'button', 'radiobutton', 'option', 'tab', 'checkbox', 'textfield', 'statictext', 'menuitem', 'combobox'], (v) => { setOrDelete(t, 'role', v); changed(); })),
      field('Name match', choose(t.exact === false ? 'contains' : 'exact', ['exact', 'contains'], (v) => { if (v === 'contains') t.exact = false; else delete t.exact; changed(); }))));
  }
  const num = (v) => (v === '' ? undefined : Number(v));
  switch (step.action) {
    case 'launch':
      parts.push(field('AUMID (Store app)', text(step.aumid, (v) => { setOrDelete(step, 'aumid', v); changed(); }, { placeholder: 'Publisher.App_id!App' })),
        field('or exe path', text(step.path, (v) => { setOrDelete(step, 'path', v); changed(); })),
        field('Only if not already open', choose(step.if_missing ? 'yes' : 'no', ['no', 'yes'], (v) => { setOrDelete(step, 'if_missing', v === 'yes' ? true : undefined); changed(); })));
      break;
    case 'wait':
      parts.push(field('Wait for', choose(step.until || '', ['', 'window', 'element'], (v) => { setOrDelete(step, 'until', v); if (v) delete step.duration; renderAll(); })));
      if (!step.until) parts.push(field('Duration (ms)', text(step.duration, (v) => { setOrDelete(step, 'duration', num(v)); changed(); }, { type: 'number', min: 0 })));
      break;
    case 'window':
      parts.push(field('Operation', choose(step.op, ['', ...cat.window_ops], (v) => { setOrDelete(step, 'op', v); changed(); })));
      break;
    case 'fill':
      parts.push(field('Value', text(step.value, (v) => { step.value = v; changed(); })));
      break;
    case 'extract':
      parts.push(h('div', { class: 'row' },
        field('Save as', text(step.name, (v) => { setOrDelete(step, 'name', v); changed(); })),
        field('Read', choose(step.extract_type || 'name', cat.extract_types, (v) => { setOrDelete(step, 'extract_type', v === 'name' ? undefined : v); changed(); }))));
      break;
    case 'assert':
      parts.push(h('div', { class: 'row' },
        field('Property', choose(step.property, ['', ...cat.assert_properties], (v) => { setOrDelete(step, 'property', v); changed(); })),
        field('Equals', text(step.equals === undefined ? '' : String(step.equals), (v) => {
          setOrDelete(step, 'equals', v === '' ? undefined : v === 'true' ? true : v === 'false' ? false : v); changed();
        }, { placeholder: 'true' }))));
      break;
    case 'include':
      parts.push(field('Flow', choose(step.flow, ['', ...state.flows.map((x) => x.name).filter((n) => n !== f.name)], (v) => { setOrDelete(step, 'flow', v); changed(); })),
        field('Params (JSON)', h('textarea', { rows: 3, oninput: (e) => {
          try { step.params = e.target.value.trim() ? JSON.parse(e.target.value) : undefined; e.target.style.borderColor = ''; changed(); }
          catch { e.target.style.borderColor = 'var(--fail)'; }
        } }, step.params ? JSON.stringify(step.params) : '')));
      break;
  }
  parts.push(h('div', { class: 'row' },
    field('Engine', engineSelect(Array.isArray(step.engine) ? step.engine.join(',') : step.engine, (v) => { setOrDelete(step, 'engine', v || undefined); changed(); })),
    field('Timeout (ms)', text(step.timeout, (v) => { setOrDelete(step, 'timeout', num(v)); changed(); }, { type: 'number', min: 1 }))),
  field('If it fails', choose(step.optional ? 'continue' : 'stop the flow', ['stop the flow', 'continue'], (v) => { setOrDelete(step, 'optional', v === 'continue' ? true : undefined); changed(); })),
  h('div', { class: 'actions' },
    h('button', { class: 'small', disabled: i === 0, onclick: () => move(i, -1) }, '◀ Move'),
    h('button', { class: 'small', disabled: i === f.actions.length - 1, onclick: () => move(i, 1) }, 'Move ▶'),
    h('button', { class: 'small', onclick: () => { f.actions.splice(i + 1, 0, structuredClone(step)); state.selected = i + 1; renderAll(); } }, 'Duplicate'),
    h('button', { class: 'small', disabled: f.actions.length === 1, onclick: () => { f.actions.splice(i, 1); state.selected = Math.min(i, f.actions.length - 1); renderAll(); } }, 'Delete')));
  parts.push(lastResult(String(i + 1)));
  return h('div', {}, ...parts);
}

function move(i, delta) {
  const a = state.flow.actions;
  [a[i], a[i + delta]] = [a[i + delta], a[i]];
  state.selected = i + delta;
  renderAll();
}

function lastResult(key) {
  const r = state.results[key];
  if (!r) return h('p', { class: 'help' }, 'Not run yet in this view.');
  const subs = Object.values(state.results).filter((s) => s.key?.startsWith(`${key}.`));
  return h('div', {},
    h('h2', {}, 'Last run'),
    h('p', { class: 'help' }, r.skipped ? 'Skipped (an earlier step failed).' : r.ok ? `OK${r.fallback ? ' after fallback' : ''} in ${r.ms} ms` : `Failed: ${r.error || ''}`),
    r.output !== undefined ? h('p', { class: 'help' }, `Output: ${JSON.stringify(r.output)}`) : null,
    ...(r.attempts || []).map((a) => h('div', { class: `attempt ${a.ok ? 'ok' : 'fail'}` },
      h('strong', {}, ENGINE_LABEL[a.engine] || a.engine), ` · ${a.ok ? 'ok' : 'failed'} · ${a.ms} ms`,
      a.error ? h('pre', {}, a.error) : null,
      a.detail ? h('pre', {}, JSON.stringify(a.detail, null, 1)) : null)),
    ...subs.map((s) => h('div', { class: `attempt ${s.ok ? 'ok' : 'fail'}` },
      h('strong', {}, `${s.key} ${s.label || s.action}`), ` · ${s.ok ? 'ok' : 'failed'} via ${ENGINE_LABEL[s.engine] || s.engine || '-'} · ${s.ms} ms${s.fallback ? ' · fallback' : ''}`,
      ...(s.attempts || []).filter((a) => !a.ok).map((a) => h('pre', {}, `${a.engine}: ${a.error}`)))));
}

function jsonEditor() {
  const area = h('textarea', { rows: 28, spellcheck: 'false', 'aria-label': 'Flow JSON' }, JSON.stringify(state.flow, null, 2));
  const problems = h('ul', { class: 'problems' });
  return h('div', {},
    h('p', { class: 'help' }, 'The whole flow as JSON: a top-level "actions" array, one object per step (like parse.lehana.in).'),
    area,
    h('div', { class: 'actions' }, h('button', { onclick: async () => {
      let parsed;
      try { parsed = JSON.parse(area.value); } catch (err) { problems.replaceChildren(h('li', {}, `JSON: ${err.message}`)); return; }
      const { problems: list } = await api('/api/validate', { method: 'POST', body: JSON.stringify(parsed) });
      problems.replaceChildren(...list.map((p) => h('li', {}, p)));
      if (!list.length) { state.flow = parsed; state.selected = -1; renderAll(); log('JSON applied (not saved yet)', 'ok'); }
    } }, 'Apply JSON')),
    problems);
}

function renderAll() {
  renderToolbar();
  renderCanvas();
  renderInspector();
  loadFlows().catch(() => {});
}

window.addEventListener('resize', () => renderCanvas());

(async function init() {
  state.catalog = await api('/api/actions');
  loadEngines(); // starts a PowerShell host to check UIA: slow, so the page does not wait for it
  await Promise.all([loadScreenOff(), loadFlows(), loadRuns()]);
  const params = new URLSearchParams(location.search);
  if (params.get('run')) await openRun(params.get('run'));
  else if (params.get('flow')) await openFlow(params.get('flow'));
  else if (state.flows.length) await openFlow(state.flows[0].name);
})();
