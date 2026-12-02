// Flow validation. Returns a list of problems ([] = valid) so the studio can show every one at once.
import { ACTIONS, ENGINES, WINDOW_OPS, ASSERT_PROPERTIES, EXTRACT_TYPES, TARGET_KEYS } from './actions.js';

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function engineList(value) {
  if (value === undefined || value === null || value === '') return null;
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list.map((e) => String(e).trim()).filter(Boolean);
}

function checkEngines(value, where, problems) {
  const list = engineList(value);
  if (list === null) return;
  if (!list.length) problems.push(`${where}: engine list is empty`);
  for (const e of list) if (!ENGINES.includes(e)) problems.push(`${where}: unknown engine "${e}" (use ${ENGINES.join(' or ')})`);
}

function checkTarget(target, where, problems) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    problems.push(`${where}: "target" must be an object such as {"name": "Save"} or {"native_id": "DarkBtn"}`);
    return;
  }
  if (!target.name && !target.native_id && !target.text) problems.push(`${where}: target needs "name", "native_id" or "text"`);
  for (const key of Object.keys(target)) {
    if (!TARGET_KEYS.includes(key)) problems.push(`${where}: unknown target key "${key}"`);
  }
}

export function validateFlow(flow) {
  const problems = [];
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return ['A flow must be a JSON object with an "actions" array.'];
  if (!NAME.test(flow.name || '')) problems.push('"name" must be lower-case letters, digits and hyphens (it is also the file name).');
  if (!Array.isArray(flow.actions) || !flow.actions.length) problems.push('"actions" must be a non-empty array.');
  checkEngines(flow.engines, 'flow', problems);
  if (flow.params !== undefined && (typeof flow.params !== 'object' || Array.isArray(flow.params))) problems.push('"params" must be an object of default values.');
  (flow.actions || []).forEach((step, i) => {
    const where = `step ${i + 1}`;
    if (!step || typeof step !== 'object') { problems.push(`${where}: must be an object`); return; }
    const spec = ACTIONS[step.action];
    if (!spec) { problems.push(`${where}: unknown action "${step.action}"`); return; }
    checkEngines(step.engine, where, problems);
    if (step.timeout !== undefined && !(Number.isFinite(step.timeout) && step.timeout > 0)) problems.push(`${where}: "timeout" must be a positive number of ms`);
    switch (step.action) {
      case 'launch':
        if (!step.path && !step.aumid) problems.push(`${where}: launch needs "path" or "aumid"`);
        break;
      case 'wait':
        if (step.duration === undefined && !step.until) problems.push(`${where}: wait needs "duration" (ms) or "until"`);
        if (step.until && !['window', 'element'].includes(step.until)) problems.push(`${where}: "until" must be "window" or "element"`);
        if (step.until === 'element') checkTarget(step.target, where, problems);
        if (step.until === 'window' && !(step.window || step.app || flow.window || flow.app)) problems.push(`${where}: wait for a window needs "window" or "app"`);
        break;
      case 'window':
        if (!WINDOW_OPS.includes(step.op)) problems.push(`${where}: "op" must be one of ${WINDOW_OPS.join(', ')}`);
        break;
      case 'select': case 'click':
        checkTarget(step.target, where, problems);
        break;
      case 'fill':
        checkTarget(step.target, where, problems);
        if (step.value === undefined) problems.push(`${where}: fill needs "value"`);
        break;
      case 'extract':
        checkTarget(step.target, where, problems);
        if (!step.name) problems.push(`${where}: extract needs "name" (the output variable)`);
        if (step.extract_type && !EXTRACT_TYPES.includes(step.extract_type)) problems.push(`${where}: "extract_type" must be one of ${EXTRACT_TYPES.join(', ')}`);
        break;
      case 'assert':
        checkTarget(step.target, where, problems);
        if (!ASSERT_PROPERTIES.includes(step.property)) problems.push(`${where}: "property" must be one of ${ASSERT_PROPERTIES.join(', ')}`);
        break;
      case 'include':
        if (!NAME.test(step.flow || '')) problems.push(`${where}: include needs "flow" (another flow's name)`);
        break;
    }
  });
  return problems;
}
