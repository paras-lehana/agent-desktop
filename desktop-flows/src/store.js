// Flows are JSON files in flowsDir (<name>.json). Runs are JSON files in runsDir/<YYYY-MM-DD>/<id>.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateFlow } from './schema.js';

const SAFE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RUN_ID = /^[0-9]{14}-[0-9a-f]{8}$/;

export function createStore({ flowsDir, runsDir }) {
  mkdirSync(flowsDir, { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  function flowPath(name) {
    if (!SAFE.test(name || '')) throw new Error(`bad flow name "${name}"`);
    return join(flowsDir, `${name}.json`);
  }

  function writeAtomic(path, text) {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  }

  return {
    flowsDir,
    runsDir,
    listFlows() {
      return readdirSync(flowsDir).filter((f) => f.endsWith('.json')).sort().map((f) => {
        const name = f.slice(0, -5);
        try {
          const flow = JSON.parse(readFileSync(join(flowsDir, f), 'utf8'));
          return { name, description: flow.description || '', steps: flow.actions?.length || 0, app: flow.app || '', problems: validateFlow(flow).length };
        } catch (err) {
          return { name, description: '', steps: 0, app: '', problems: 1, error: err.message };
        }
      });
    },
    loadFlow(name) {
      const path = flowPath(name);
      if (!existsSync(path)) throw new Error(`no flow named "${name}"`);
      return JSON.parse(readFileSync(path, 'utf8'));
    },
    saveFlow(flow) {
      const problems = validateFlow(flow);
      if (problems.length) return { ok: false, problems };
      writeAtomic(flowPath(flow.name), JSON.stringify(flow, null, 2) + '\n');
      return { ok: true, problems: [] };
    },
    saveRun(run) {
      const day = run.started_at.slice(0, 10);
      const dir = join(runsDir, day);
      mkdirSync(dir, { recursive: true });
      writeAtomic(join(dir, `${run.id}.json`), JSON.stringify(run, null, 2) + '\n');
    },
    listRuns({ limit = 50, flow, source } = {}) {
      const out = [];
      const days = readdirSync(runsDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
      for (const day of days) {
        const files = readdirSync(join(runsDir, day)).filter((f) => f.endsWith('.json')).sort().reverse();
        for (const f of files) {
          try {
            const r = JSON.parse(readFileSync(join(runsDir, day, f), 'utf8'));
            if (flow && r.flow !== flow) continue;
            if (source && r.source !== source) continue;
            const fallbacks = (r.steps || []).filter((s) => s.fallback).length;
            out.push({ id: r.id, flow: r.flow, source: r.source, ok: r.ok, ms: r.ms, started_at: r.started_at, engines: r.engines, error: r.error, fallbacks });
          } catch { /* a half-written run is skipped */ }
          if (out.length >= limit) return out;
        }
      }
      return out;
    },
    loadRun(id) {
      if (!RUN_ID.test(id || '')) throw new Error('bad run id');
      const day = `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}`;
      const path = join(runsDir, day, `${id}.json`);
      if (!existsSync(path)) {
        // Runs are filed by their UTC start date; look in every day folder as a fallback.
        for (const d of readdirSync(runsDir)) {
          const p = join(runsDir, d, `${id}.json`);
          if (existsSync(p) && statSync(p).isFile()) return JSON.parse(readFileSync(p, 'utf8'));
        }
        throw new Error('run not found');
      }
      return JSON.parse(readFileSync(path, 'utf8'));
    },
  };
}
