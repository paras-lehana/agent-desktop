#!/usr/bin/env node
// desktop-flow: run, validate and serve desktop action flows.
//   desktop-flow run <flow|file.json> [--param k=v ...] [--engines agent-desktop,uia] [--source name] [--json]
//   desktop-flow validate <flow|file.json>
//   desktop-flow list | engines
//   desktop-flow serve [--port 4790]
// Global: --config <config.json>
import { existsSync, readFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { createStore } from '../src/store.js';
import { runFlow } from '../src/runner.js';
import { validateFlow } from '../src/schema.js';
import { createUiaEngine } from '../src/engines/uia.js';
import { createAgentDesktopEngine } from '../src/engines/agent-desktop.js';
import { createStudioServer } from '../src/server.js';

function parseArgs(argv) {
  const out = { _: [], params: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--param') {
      const [k, ...v] = String(argv[++i] || '').split('=');
      if (!k || !v.length) throw new Error('--param needs key=value');
      out.params[k] = v.join('=');
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

function makeEngines(cfg) {
  return {
    'agent-desktop': createAgentDesktopEngine(cfg.agentDesktop),
    uia: createUiaEngine(cfg.uia),
  };
}

function resolveFlow(store, ref) {
  if (ref && ref.endsWith('.json') && existsSync(ref)) return JSON.parse(readFileSync(ref, 'utf8'));
  return store.loadFlow(ref);
}

function summary(run) {
  const lines = [`${run.ok ? 'PASS' : 'FAIL'} ${run.flow} in ${run.ms} ms (engines ${run.engines.join(' > ')})`];
  for (const s of run.steps) {
    const mark = s.skipped ? '-' : s.ok ? (s.fallback ? '~' : '+') : (s.optional ? '?' : 'x');
    const tries = s.attempts.map((a) => `${a.engine} ${a.ok ? 'ok' : 'failed'} ${a.ms}ms`).join(', ');
    lines.push(`  ${mark} ${s.key} ${s.action}${s.label ? ` (${s.label})` : ''} ${s.ms}ms ${tries}${s.error ? ` — ${s.error}` : ''}`);
  }
  if (run.error) lines.push(`  error: ${run.error}`);
  return lines.join('\n');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const cfg = loadConfig(args.config);
  const store = createStore(cfg);
  switch (command) {
    case 'run': {
      const flow = resolveFlow(store, args._[0]);
      const engines = makeEngines(cfg);
      try {
        const run = await runFlow({
          flow,
          params: args.params,
          engines: args.engines,
          source: args.source || 'cli',
          engines_impl: engines,
          defaultEngines: cfg.engines,
          loadFlow: (name) => store.loadFlow(name),
        });
        store.saveRun(run);
        process.stdout.write(args.json ? JSON.stringify(run) + '\n' : summary(run) + '\n');
        process.exitCode = run.ok ? 0 : 1;
      } finally {
        for (const e of Object.values(engines)) e.close();
      }
      return;
    }
    case 'validate': {
      const problems = validateFlow(resolveFlow(store, args._[0]));
      process.stdout.write(problems.length ? problems.map((p) => `- ${p}`).join('\n') + '\n' : 'valid\n');
      process.exitCode = problems.length ? 1 : 0;
      return;
    }
    case 'list':
      for (const f of store.listFlows()) process.stdout.write(`${f.name}\t${f.steps} steps\t${f.problems ? 'INVALID' : 'ok'}\t${f.description}\n`);
      return;
    case 'engines': {
      const engines = makeEngines(cfg);
      const status = {};
      for (const [name, engine] of Object.entries(engines)) status[name] = await engine.status();
      for (const e of Object.values(engines)) e.close();
      process.stdout.write(JSON.stringify({ default_order: cfg.engines, config: cfg._file, engines: status }, null, 2) + '\n');
      return;
    }
    case 'serve': {
      const port = Number(args.port || cfg.port);
      const engines = makeEngines(cfg);
      const server = createStudioServer({ config: cfg, store, engines });
      server.listen(port, '127.0.0.1', () => process.stdout.write(`desktop-flows studio: http://127.0.0.1:${port}/  (flows ${cfg.flowsDir}, runs ${cfg.runsDir})\n`));
      const stop = () => { for (const e of Object.values(engines)) e.close(); server.close(); process.exit(0); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }
    default:
      process.stdout.write('usage: desktop-flow run <flow> [--param k=v] [--engines a,b] [--json] | validate <flow> | list | engines | serve [--port n]\n');
      process.exitCode = command ? 2 : 0;
  }
}

main().catch((err) => {
  process.stderr.write(`desktop-flow: ${err.message}\n`);
  process.exitCode = 2;
});
