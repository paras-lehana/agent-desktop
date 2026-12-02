import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { setIniValue } from '../src/screen-off.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-flows-'));
  const flowsDir = join(root, 'flows');
  mkdirSync(flowsDir);
  writeFileSync(join(flowsDir, 'demo.json'), JSON.stringify({ name: 'demo', app: 'Demo.exe', actions: [{ action: 'wait', duration: 5 }] }));
  const settingsPath = join(root, 'settings.ini');
  writeFileSync(settingsPath, '[Lighting]\r\nAura=1\r\n\r\n[Aura]\r\nMethod=profile\r\nWakeEffect=breathing\r\n');
  const store = createStore({ flowsDir, runsDir: join(root, 'runs') });
  const config = { engines: ['agent-desktop', 'uia'], screenOff: { settingsPath } };
  const engines = { uia: { status: async () => ({ available: true }), perform: async () => ({}), close() {} } };
  const server = createStudioServer({ config, store, engines });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}`, settingsPath })));
}

const json = (r) => r.json();
const H = { 'Content-Type': 'application/json', 'X-Desktop-Flows': '1' };

test('API: flows, run, run record, events', async () => {
  const { server, base } = await setup();
  try {
    const flows = await fetch(`${base}/api/flows`).then(json);
    assert.equal(flows.flows[0].name, 'demo');
    const started = await fetch(`${base}/api/flows/demo/run`, { method: 'POST', headers: H, body: '{}' });
    assert.equal(started.status, 202);
    const { run_id } = await started.json();
    assert.match(run_id, /^\d{14}-[0-9a-f]{8}$/);
    const events = await fetch(`${base}/api/runs/${run_id}/events`).then((r) => r.text());
    assert.match(events, /"type":"run-end"/);
    let record;
    for (let i = 0; i < 20 && !record; i++) {
      const r = await fetch(`${base}/api/runs/${run_id}`);
      if (r.ok) record = (await r.json()).run;
      else await new Promise((res) => setTimeout(res, 25));
    }
    assert.equal(record.ok, true);
    assert.equal(record.source, 'studio');
    const list = await fetch(`${base}/api/runs`).then(json);
    assert.equal(list.runs[0].id, run_id);
  } finally { server.close(); }
});

test('API refuses changes without the X-Desktop-Flows header and from other hosts', async () => {
  const { server, base } = await setup();
  try {
    const r = await fetch(`${base}/api/flows/demo/run`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 403);
    const put = await fetch(`${base}/api/flows/demo`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(put.status, 403);
    const { request } = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const req = request(`${base}/api/flows`, { headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally { server.close(); }
});

test('API rejects an invalid flow on save with its problems', async () => {
  const { server, base } = await setup();
  try {
    const r = await fetch(`${base}/api/flows/demo`, { method: 'PUT', headers: H, body: JSON.stringify({ name: 'demo', actions: [{ action: 'click' }] }) });
    assert.equal(r.status, 422);
    const body = await r.json();
    assert.ok(body.problems.length);
  } finally { server.close(); }
});

test('Screen Off settings: read, write engine order, keep other lines and CRLF', async () => {
  const { server, base, settingsPath } = await setup();
  try {
    const before = await fetch(`${base}/api/screen-off`).then(json);
    assert.equal(before.engines, 'uia');
    const after = await fetch(`${base}/api/screen-off`, { method: 'PUT', headers: H, body: JSON.stringify({ engines: 'agent-desktop,uia', flows_cli: 'C:\\x\\desktop-flow.js' }) }).then(json);
    assert.equal(after.engines, 'agent-desktop,uia');
    const text = readFileSync(settingsPath, 'utf8');
    assert.match(text, /\[Aura\]\r\nMethod=profile\r\nWakeEffect=breathing\r\nEngines=agent-desktop,uia\r\nFlowsCli=C:\\x\\desktop-flow.js/);
    assert.match(text, /\[Lighting\]\r\nAura=1/);
    const bad = await fetch(`${base}/api/screen-off`, { method: 'PUT', headers: H, body: JSON.stringify({ engines: 'robot' }) });
    assert.equal(bad.status, 400);
  } finally { server.close(); }
});

test('setIniValue replaces in place and creates a missing section', () => {
  assert.equal(setIniValue('[Aura]\nEngines=uia\n', 'Aura', 'Engines', 'agent-desktop'), '[Aura]\nEngines=agent-desktop\n');
  assert.equal(setIniValue('[A]\nx=1\n', 'Aura', 'Engines', 'uia'), '[A]\nx=1\n\n[Aura]\nEngines=uia\n');
});
