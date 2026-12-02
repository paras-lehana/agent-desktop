// The "agent-desktop" engine: one agent-desktop CLI call per command (find, select, click, is, ...).
// Every command prints one JSON envelope {ok, data | error}. Selectable items use `select` (verified
// SelectionItemPattern); `click` on them can "succeed" with no effect (Armoury Crate, 2026-11-19).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const POLL_MS = 250;

function call(binary, args, { timeoutMs, globalArgs }) {
  return new Promise((resolve, reject) => {
    execFile(binary, [...args, ...globalArgs], { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      let envelope = null;
      try { envelope = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { /* handled below */ }
      if (!envelope) return reject(new Error(err ? `agent-desktop ${args[0]} failed: ${err.message}` : `agent-desktop ${args[0]}: no JSON output`));
      resolve(envelope);
    });
  });
}

function failure(envelope, what) {
  const e = envelope.error || {};
  const checks = e.details?.last_report?.report?.checks?.filter((c) => c.status !== 'pass').map((c) => `${c.check}: ${c.reason || c.status}`);
  const reason = [e.code, e.details?.kind, checks?.join(', ')].filter(Boolean).join(' · ');
  return Object.assign(new Error(`${what}: ${reason || e.message || 'failed'}`), { detail: { code: e.code, disposition: e.disposition } });
}

export function createAgentDesktopEngine({ binary, allowUnknownVisibility = true, callTimeoutMs = 20000 } = {}) {
  // The flag exists only in the patched fork build; a stock binary would reject it, so detect once.
  let globalArgs = null;
  let patched = null;
  async function flags() {
    if (globalArgs) return globalArgs;
    const help = await new Promise((resolve) => execFile(binary, ['find', '--help'], { windowsHide: true, timeout: 10000 }, (e, out) => resolve(String(out || ''))));
    patched = help.includes('--allow-unknown-visibility');
    globalArgs = allowUnknownVisibility && patched ? ['--allow-unknown-visibility'] : [];
    return globalArgs;
  }
  const run = async (args) => call(binary, args, { timeoutMs: callTimeoutMs, globalArgs: await flags() });

  async function scope(step) {
    if (step.app) return ['--app', step.app];
    if (!step.window) throw new Error('agent-desktop needs "app" (or a window title)');
    const env = await run(['list-windows']);
    const windows = Array.isArray(env.data) ? env.data : env.data?.windows || [];
    const w = windows.find((x) => x.title === step.window);
    if (!w) throw new Error(`window "${step.window}" not found`);
    return ['--window-id', w.id];
  }

  function findArgs(target) {
    const args = [];
    if (target.native_id) args.push('--native-id', target.native_id);
    if (target.name) args.push('--name', target.name);
    if (target.name && target.exact !== false) args.push('--exact');
    if (target.role) args.push('--role', target.role);
    if (target.text) args.push('--text', target.text);
    return args;
  }

  // Polls `find` until the target exists (or the step timeout passes). Returns data.match.
  async function find(step, { quietMissing = false } = {}) {
    const where = await scope(step);
    const deadline = Date.now() + (Number(step.timeout) || 10000);
    for (;;) {
      const env = await run(['find', ...where, ...findArgs(step.target), '--first']);
      if (!env.ok) throw failure(env, 'find');
      if (env.data?.match) return env.data.match;
      if (Date.now() >= deadline) {
        if (quietMissing) return null;
        throw new Error(`element not found: ${JSON.stringify(step.target)}`);
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  async function is(ref, property) {
    const env = await run(['is', ref, '--property', property]);
    if (!env.ok) throw failure(env, `is ${property}`);
    return env.data?.result;
  }

  async function act(args, what) {
    const env = await run(args);
    if (!env.ok) throw failure(env, what);
    return env.data;
  }

  async function waitWindow(step) {
    const deadline = Date.now() + (Number(step.timeout) || 40000);
    for (;;) {
      const env = await run(['list-windows']);
      const windows = Array.isArray(env.data) ? env.data : env.data?.windows || [];
      const w = windows.find((x) => (step.window && x.title === step.window) || (step.app && String(x.app_name).toLowerCase() === String(step.app).toLowerCase()));
      if (w) return { window: w.title, app: w.app_name, id: w.id };
      if (Date.now() >= deadline) throw new Error('window not found');
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  return {
    name: 'agent-desktop',
    async perform(step) {
      if (!binary || !existsSync(binary)) throw new Error(`agent-desktop binary not found: ${binary || '(not configured)'}`);
      switch (step.action) {
        case 'wait': {
          if (step.until === 'window') return { detail: await waitWindow(step) };
          const m = await find(step);
          return { detail: { name: m.name, role: m.role } };
        }
        case 'select': {
          const m = await find(step);
          const data = await act(['select', m.ref_id, m.name || step.target.name], 'select');
          if (data?.disposition?.delivery !== 'delivered_verified' && !(await is(m.ref_id, 'selected'))) {
            throw new Error(`select delivered (${data?.disposition?.delivery}) but ${m.name} is not selected`);
          }
          return { detail: { name: m.name, role: m.role, delivery: data?.disposition?.delivery, via: data?.steps?.map((s) => s.label) } };
        }
        case 'click': {
          const m = await find(step);
          const data = await act(['click', m.ref_id], 'click');
          return { detail: { name: m.name, role: m.role, delivery: data?.disposition?.delivery, via: data?.steps?.map((s) => s.label) } };
        }
        case 'fill': {
          const m = await find(step);
          const data = await act(['set-value', m.ref_id, String(step.value)], 'set-value');
          return { detail: { name: m.name, delivery: data?.disposition?.delivery } };
        }
        case 'extract': {
          const m = await find(step);
          const kind = step.extract_type || 'name';
          const value = kind === 'selected' ? await is(m.ref_id, 'selected') : kind === 'value' ? m.value : m.name;
          return { value, detail: { name: m.name, role: m.role } };
        }
        case 'assert': {
          if (step.property === 'exists') return { value: Boolean(await find(step, { quietMissing: true })) };
          const m = await find(step);
          if (step.property === 'name') return { value: m.name, detail: { role: m.role } };
          if (step.property === 'value') return { value: m.value, detail: { name: m.name, role: m.role } };
          return { value: await is(m.ref_id, step.property), detail: { name: m.name, role: m.role } };
        }
        default:
          throw new Error(`agent-desktop engine cannot do "${step.action}"`);
      }
    },
    async status() {
      if (!binary || !existsSync(binary)) return { available: false, reason: `binary not found: ${binary || '(not configured)'}` };
      try {
        const env = await run(['version']);
        return {
          available: Boolean(env.ok),
          version: env.data?.version,
          binary,
          patched,
          allowUnknownVisibility: allowUnknownVisibility && patched,
        };
      } catch (err) {
        return { available: false, reason: err.message };
      }
    },
    close() {},
  };
}
