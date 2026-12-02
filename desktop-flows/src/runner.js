// Runs a flow step by step. Each step tries the engines in order (step "engine" > caller > flow
// "engines" > config) and falls back to the next one when an engine fails or cannot do that action.
// Every attempt is recorded, so the studio can draw which engine did what and how long it took.
import { randomUUID } from 'node:crypto';
import { NATIVE, SUPPORT } from './actions.js';
import { engineList, validateFlow } from './schema.js';
import { fill } from './template.js';

const DEFAULT_TIMEOUT_MS = { wait: 40000, launch: 15000, window: 10000 };
const ELEMENT_TIMEOUT_MS = 10000;
const MAX_INCLUDE_DEPTH = 5;

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('run cancelled')); }, { once: true });
});

function stepTimeout(step, flow) {
  return step.timeout || flow.timeout || DEFAULT_TIMEOUT_MS[step.action] || ELEMENT_TIMEOUT_MS;
}

function compare(actual, expected) {
  if (typeof expected === 'boolean') return actual === expected || String(actual) === String(expected);
  return String(actual) === String(expected);
}

/**
 * @param {object} o
 * @param {object} o.flow            flow object (validated here)
 * @param {object} [o.params]        caller params (override flow.params)
 * @param {string[]|string} [o.engines] caller engine order
 * @param {object} o.engines_impl    { 'agent-desktop': engine, uia: engine }
 * @param {(name:string)=>object} [o.loadFlow] resolves an included flow by name
 * @param {string[]} [o.defaultEngines]
 * @param {(event:object)=>void} [o.onEvent]
 */
export async function runFlow(o) {
  const run = {
    id: o.id || `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`,
    flow: o.flow?.name,
    source: o.source || 'cli',
    started_at: new Date().toISOString(),
    params: {},
    engines: [],
    ok: false,
    ms: 0,
    steps: [],
    outputs: {},
  };
  const t0 = Date.now();
  const emit = (event) => { try { o.onEvent?.({ run_id: run.id, ...event }); } catch { /* a viewer must never break a run */ } };
  emit({ type: 'run-start', run: { ...run } });
  try {
    const result = await runSteps(o, o.flow, { ...(o.params || {}) }, run, emit, 0, '');
    run.ok = result.ok;
    run.error = result.error;
    run.outputs = result.vars_out;
  } catch (err) {
    run.ok = false;
    run.error = err.message;
  }
  run.ms = Date.now() - t0;
  run.finished_at = new Date().toISOString();
  emit({ type: 'run-end', run });
  return run;
}

async function runSteps(o, flow, callerParams, run, emit, depth, prefix) {
  const problems = validateFlow(flow);
  if (problems.length) throw new Error(`flow "${flow?.name}" is invalid: ${problems.join('; ')}`);
  const vars = { ...(flow.params || {}), ...callerParams };
  const order = engineList(o.engines) || engineList(flow.engines) || o.defaultEngines || ['agent-desktop', 'uia'];
  if (depth === 0) { run.params = { ...vars }; run.engines = order; }
  const outputs = {};
  let failed = null;
  for (let i = 0; i < flow.actions.length; i++) {
    const raw = flow.actions[i];
    const key = `${prefix}${i + 1}`;
    let label = raw.label || '';
    try { label = fill(label, { ...vars, ...outputs }); } catch { /* the step itself reports the missing value */ }
    const record = { key, index: i, action: raw.action, label, ok: false, ms: 0, attempts: [] };
    if (failed) {
      record.skipped = true;
      run.steps.push(record);
      emit({ type: 'step-skip', step: record });
      continue;
    }
    emit({ type: 'step-start', step: { key, index: i, action: raw.action, label } });
    const t = Date.now();
    try {
      if (o.signal?.aborted) throw new Error('run cancelled');
      const step = fill(raw, { ...vars, ...outputs }, `step ${key}`);
      step.app = step.app ?? flow.app;
      step.window = step.window ?? flow.window;
      step.timeout = stepTimeout(step, flow);
      if (step.action === 'include') {
        if (depth >= MAX_INCLUDE_DEPTH) throw new Error(`include depth over ${MAX_INCLUDE_DEPTH}`);
        if (!o.loadFlow) throw new Error('include is not available here');
        const sub = o.loadFlow(step.flow);
        record.flow = step.flow;
        const child = await runSteps({ ...o, engines: engineList(step.engine) || o.engines }, sub, step.params || {}, run, emit, depth + 1, `${key}.`);
        Object.assign(outputs, child.vars_out);
        if (!child.ok) throw new Error(`included flow "${step.flow}" failed: ${child.error}`);
        record.ok = true;
      } else if (step.action === 'wait' && !step.until) {
        await sleep(Number(step.duration) || 0, o.signal);
        record.ok = true;
        record.engine = 'runner';
      } else {
        const engines = engineList(step.engine) || order;
        const usable = engines.filter((e) => SUPPORT[e]?.has(step.action) && o.engines_impl?.[e]);
        if (!usable.length) throw new Error(`no engine in [${engines.join(', ')}] can do "${step.action}"`);
        let result = null;
        for (const name of usable) {
          const at = Date.now();
          try {
            const out = await o.engines_impl[name].perform(step);
            const attempt = { engine: name, ok: true, ms: Date.now() - at, detail: out?.detail };
            if (step.action === 'assert') {
              const expected = step.equals ?? true;
              if (!compare(out?.value, expected)) {
                attempt.ok = false;
                attempt.error = `${step.property} is ${JSON.stringify(out?.value)}, expected ${JSON.stringify(expected)}`;
                record.attempts.push(attempt);
                emit({ type: 'attempt', key, attempt });
                // A wrong value is the app's state, not an engine fault: do not ask the next engine.
                throw Object.assign(new Error(attempt.error), { final: true });
              }
            }
            record.attempts.push(attempt);
            emit({ type: 'attempt', key, attempt });
            result = out || {};
            record.engine = name;
            break;
          } catch (err) {
            if (err.final) throw err;
            const attempt = { engine: name, ok: false, ms: Date.now() - at, error: err.message, detail: err.detail };
            record.attempts.push(attempt);
            emit({ type: 'attempt', key, attempt });
          }
        }
        if (!result) throw new Error(record.attempts.map((a) => `${a.engine}: ${a.error}`).join(' | '));
        record.fallback = record.attempts.length > 1;
        if (step.action === 'extract') outputs[step.name] = result.value;
        if (result.value !== undefined) record.output = result.value;
        record.ok = true;
      }
    } catch (err) {
      record.ok = false;
      record.error = err.message;
      if (raw.optional) record.optional = true;
      else failed = err.message;
    }
    record.ms = Date.now() - t;
    run.steps.push(record);
    emit({ type: 'step-end', step: record });
  }
  return { ok: !failed, error: failed, vars_out: outputs };
}
