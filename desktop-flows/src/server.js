// Local studio server: static UI + JSON API + live run events (Server-Sent Events).
// Listens on 127.0.0.1 only. Requests that change anything must send "X-Desktop-Flows: 1" (a browser
// page on another site cannot add that header without a CORS preflight, which this server never allows).
import { createServer as createHttpServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { ACTIONS, ENGINES, SUPPORT, WINDOW_OPS, ASSERT_PROPERTIES, EXTRACT_TYPES } from './actions.js';
import { validateFlow } from './schema.js';
import { runFlow } from './runner.js';
import { readScreenOff, writeScreenOff } from './screen-off.js';
import { PACKAGE_DIR } from './config.js';

const PUBLIC_DIR = join(PACKAGE_DIR, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

export function createStudioServer({ config, store, engines, run = runFlow }) {
  const live = new Map(); // run_id -> { events: [], clients: Set, done }
  let active = null;

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 1024 * 1024) throw new Error('request too large');
      chunks.push(c);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : {};
  }

  function publish(runId, event) {
    const entry = live.get(runId);
    if (!entry) return;
    entry.events.push(event);
    for (const res of entry.clients) res.write(`data: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'run-end') {
      entry.done = true;
      for (const res of entry.clients) res.end();
      entry.clients.clear();
      setTimeout(() => live.delete(runId), 10 * 60 * 1000).unref?.();
    }
  }

  function startRun({ flow, params, engines: order, source }) {
    if (active) return { error: `a run is already in progress (${active})`, status: 409 };
    const idHolder = {};
    const promise = run({
      flow,
      params,
      engines: order,
      source: source || 'studio',
      engines_impl: engines,
      defaultEngines: config.engines,
      loadFlow: (name) => store.loadFlow(name),
      onEvent: (event) => {
        if (event.type === 'run-start') {
          idHolder.id = event.run_id;
          active = event.run_id;
          live.set(event.run_id, { events: [], clients: new Set(), done: false });
        }
        publish(event.run_id, event);
      },
    }).then((record) => {
      store.saveRun(record);
      return record;
    }).finally(() => { active = null; });
    return { promise, idHolder };
  }

  async function handleApi(req, res, url) {
    const path = url.pathname;
    const method = req.method;
    if (method !== 'GET' && req.headers['x-desktop-flows'] !== '1') return send(res, 403, { error: 'missing X-Desktop-Flows header' });

    if (path === '/api/health') return send(res, 200, { ok: true, active });
    if (path === '/api/actions') {
      const support = Object.fromEntries(Object.entries(SUPPORT).map(([k, v]) => [k, [...v]]));
      return send(res, 200, { actions: ACTIONS, engines: ENGINES, support, window_ops: WINDOW_OPS, assert_properties: ASSERT_PROPERTIES, extract_types: EXTRACT_TYPES });
    }
    if (path === '/api/engines') {
      const status = {};
      for (const [name, engine] of Object.entries(engines)) status[name] = await engine.status();
      return send(res, 200, { default_order: config.engines, engines: status });
    }
    if (path === '/api/flows' && method === 'GET') return send(res, 200, { flows: store.listFlows() });
    let m = path.match(/^\/api\/flows\/([a-z0-9-]+)$/);
    if (m && method === 'GET') {
      try { return send(res, 200, { flow: store.loadFlow(m[1]) }); } catch (err) { return send(res, 404, { error: err.message }); }
    }
    if (m && method === 'PUT') {
      const flow = await body(req);
      if (flow.name !== m[1]) return send(res, 400, { error: 'flow name must match the URL' });
      const result = store.saveFlow(flow);
      return send(res, result.ok ? 200 : 422, result);
    }
    if (path === '/api/validate' && method === 'POST') {
      const flow = await body(req);
      return send(res, 200, { problems: validateFlow(flow) });
    }
    m = path.match(/^\/api\/flows\/([a-z0-9-]+)\/run$/);
    if (m && method === 'POST') {
      const input = await body(req);
      let flow;
      try { flow = input.flow || store.loadFlow(m[1]); } catch (err) { return send(res, 404, { error: err.message }); }
      const problems = validateFlow(flow);
      if (problems.length) return send(res, 422, { problems });
      const started = startRun({ flow, params: input.params, engines: input.engines, source: 'studio' });
      if (started.error) return send(res, started.status, { error: started.error });
      // run-start is emitted synchronously before the first await, so the id is known now.
      return send(res, 202, { run_id: started.idHolder.id });
    }
    m = path.match(/^\/api\/runs\/([0-9]{14}-[0-9a-f]{8})\/events$/);
    if (m && method === 'GET') {
      const entry = live.get(m[1]);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      if (!entry) {
        try { res.write(`data: ${JSON.stringify({ type: 'run-end', run: store.loadRun(m[1]) })}\n\n`); } catch { /* unknown run */ }
        return res.end();
      }
      for (const e of entry.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
      if (entry.done) return res.end();
      entry.clients.add(res);
      req.on('close', () => entry.clients.delete(res));
      return undefined;
    }
    m = path.match(/^\/api\/runs\/([0-9]{14}-[0-9a-f]{8})$/);
    if (m && method === 'GET') {
      try { return send(res, 200, { run: store.loadRun(m[1]) }); } catch (err) { return send(res, 404, { error: err.message }); }
    }
    if (path === '/api/runs' && method === 'GET') {
      return send(res, 200, { runs: store.listRuns({ limit: Number(url.searchParams.get('limit')) || 50, flow: url.searchParams.get('flow') || undefined, source: url.searchParams.get('source') || undefined }) });
    }
    if (path === '/api/screen-off' && method === 'GET') return send(res, 200, readScreenOff(config.screenOff.settingsPath));
    if (path === '/api/screen-off' && method === 'PUT') {
      const input = await body(req);
      try { return send(res, 200, writeScreenOff(config.screenOff.settingsPath, input)); } catch (err) { return send(res, 400, { error: err.message }); }
    }
    return send(res, 404, { error: 'not found' });
  }

  function serveStatic(res, pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = normalize(join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  }

  const server = createHttpServer(async (req, res) => {
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { res.writeHead(403); return res.end('local only'); }
    const url = new URL(req.url, `http://${host}`);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return serveStatic(res, url.pathname);
    } catch (err) {
      if (!res.headersSent) send(res, 500, { error: err.message });
      else res.end();
    }
  });
  return server;
}
