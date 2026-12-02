import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFlow } from '../src/runner.js';
import { validateFlow } from '../src/schema.js';
import { fill } from '../src/template.js';

// A fake engine: `script` maps "<action>:<target name or native_id>" to a result or an Error.
function fake(name, script = {}) {
  const calls = [];
  return {
    name,
    calls,
    async perform(step) {
      const key = `${step.action}:${step.target?.name || step.target?.native_id || step.op || step.until || ''}`;
      calls.push(key);
      const r = script[key] ?? script[step.action];
      if (r instanceof Error) throw r;
      return r || { detail: { by: name } };
    },
    async status() { return { available: true }; },
    close() {},
  };
}

const flow = (actions, extra = {}) => ({ name: 'demo', app: 'Demo.exe', window: 'Demo', actions, ...extra });

test('falls back to the next engine and records both attempts', async () => {
  const ad = fake('agent-desktop', { 'select:Dark': new Error('TIMEOUT · actionability_timeout · visible: live hidden state unavailable') });
  const uia = fake('uia');
  const run = await runFlow({ flow: flow([{ action: 'select', target: { name: 'Dark' } }]), engines_impl: { 'agent-desktop': ad, uia } });
  assert.equal(run.ok, true);
  const [step] = run.steps;
  assert.equal(step.engine, 'uia');
  assert.equal(step.fallback, true);
  assert.deepEqual(step.attempts.map((a) => [a.engine, a.ok]), [['agent-desktop', false], ['uia', true]]);
  assert.match(step.attempts[0].error, /visible/);
});

test('uses the first engine when it works (no fallback)', async () => {
  const ad = fake('agent-desktop');
  const uia = fake('uia');
  const run = await runFlow({ flow: flow([{ action: 'click', target: { name: 'One' } }]), engines_impl: { 'agent-desktop': ad, uia } });
  assert.equal(run.steps[0].engine, 'agent-desktop');
  assert.equal(run.steps[0].fallback, false);
  assert.equal(uia.calls.length, 0);
});

test('skips an engine that cannot do the action (launch/window go to uia)', async () => {
  const ad = fake('agent-desktop');
  const uia = fake('uia');
  const run = await runFlow({ flow: flow([{ action: 'launch', aumid: 'X!App' }, { action: 'window', op: 'park' }]), engines_impl: { 'agent-desktop': ad, uia } });
  assert.equal(run.ok, true);
  assert.deepEqual(run.steps.map((s) => s.engine), ['uia', 'uia']);
  assert.equal(ad.calls.length, 0);
});

test('engine order: step beats caller beats flow beats default', async () => {
  const ad = fake('agent-desktop');
  const uia = fake('uia');
  const impl = { 'agent-desktop': ad, uia };
  let run = await runFlow({ flow: flow([{ action: 'click', target: { name: 'A' } }], { engines: ['uia'] }), engines_impl: impl });
  assert.equal(run.steps[0].engine, 'uia');
  run = await runFlow({ flow: flow([{ action: 'click', target: { name: 'A' } }], { engines: ['uia'] }), engines: 'agent-desktop', engines_impl: impl });
  assert.equal(run.steps[0].engine, 'agent-desktop');
  run = await runFlow({ flow: flow([{ action: 'click', target: { name: 'A' }, engine: 'uia' }]), engines: 'agent-desktop', engines_impl: impl });
  assert.equal(run.steps[0].engine, 'uia');
});

test('a failed step stops the run and later steps are marked skipped', async () => {
  const bad = new Error('element not found');
  const run = await runFlow({
    flow: flow([{ action: 'click', target: { name: 'Missing' } }, { action: 'click', target: { name: 'Next' } }]),
    engines_impl: { 'agent-desktop': fake('agent-desktop', { click: bad }), uia: fake('uia', { click: bad }) },
  });
  assert.equal(run.ok, false);
  assert.equal(run.steps[0].ok, false);
  assert.equal(run.steps[1].skipped, true);
  assert.match(run.error, /agent-desktop: element not found \| uia: element not found/);
});

test('an optional step may fail without stopping the run', async () => {
  const bad = new Error('no Clear button');
  const run = await runFlow({
    flow: flow([{ action: 'click', target: { name: 'Clear' }, optional: true }, { action: 'click', target: { name: 'One' } }]),
    engines_impl: { 'agent-desktop': fake('agent-desktop', { 'click:Clear': bad }), uia: fake('uia', { 'click:Clear': bad }) },
  });
  assert.equal(run.ok, true);
  assert.equal(run.steps[0].optional, true);
  assert.equal(run.steps[1].ok, true);
});

test('assert compares the value and never asks a second engine about app state', async () => {
  const ad = fake('agent-desktop', { assert: { value: false } });
  const uia = fake('uia', { assert: { value: true } });
  const run = await runFlow({ flow: flow([{ action: 'assert', target: { native_id: 'DarkBtn' }, property: 'selected' }]), engines_impl: { 'agent-desktop': ad, uia } });
  assert.equal(run.ok, false);
  assert.equal(uia.calls.length, 0);
  assert.match(run.error, /selected is false, expected true/);
});

test('params fill placeholders, extract stores outputs, include runs a sub-flow', async () => {
  const sub = { name: 'pick', app: 'Demo.exe', params: { effect_id: 'DarkBtn' }, actions: [{ action: 'select', target: { native_id: '{{effect_id}}' } }] };
  const uia = fake('uia', { extract: { value: 'Display is 3' } });
  const run = await runFlow({
    flow: flow([
      { action: 'include', flow: 'pick', params: { effect_id: '{{wanted}}' } },
      { action: 'extract', name: 'display', target: { native_id: 'CalculatorResults' } },
    ], { params: { wanted: 'BreathBtn' } }),
    engines: 'uia',
    engines_impl: { uia },
    loadFlow: (n) => { assert.equal(n, 'pick'); return sub; },
  });
  assert.equal(run.ok, true, run.error);
  assert.ok(uia.calls.includes('select:BreathBtn'));
  assert.deepEqual(run.outputs, { display: 'Display is 3' });
  assert.deepEqual(run.steps.map((s) => s.key), ['1.1', '1', '2']);
});

test('an unknown placeholder fails the step instead of becoming empty', () => {
  assert.throws(() => fill({ target: { native_id: '{{nope}}' } }, {}), /no value for \{\{nope\}\}/);
});

test('events stream run-start, step and run-end in order', async () => {
  const events = [];
  await runFlow({ flow: flow([{ action: 'wait', duration: 1 }]), engines_impl: {}, onEvent: (e) => events.push(e.type) });
  assert.deepEqual(events, ['run-start', 'step-start', 'step-end', 'run-end']);
});

test('validation lists every problem', () => {
  const problems = validateFlow({ name: 'Bad Name', engines: ['robot'], actions: [{ action: 'select' }, { action: 'fly' }, { action: 'window', op: 'spin' }] });
  assert.ok(problems.some((p) => /name/.test(p)));
  assert.ok(problems.some((p) => /unknown engine "robot"/.test(p)));
  assert.ok(problems.some((p) => /step 1: "target"/.test(p)));
  assert.ok(problems.some((p) => /unknown action "fly"/.test(p)));
  assert.ok(problems.some((p) => /"op" must be one of/.test(p)));
});

test('bundled flows are valid', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../flows/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const problems = validateFlow(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
    assert.deepEqual(problems, [], f);
  }
});
