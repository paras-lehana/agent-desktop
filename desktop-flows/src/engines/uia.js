// The "uia" engine: direct Windows UI Automation through one long-running PowerShell host
// (uia-host.ps1). This is the method Screen Off has used since 1.8, so it is the fallback.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const HOST = join(dirname(fileURLToPath(import.meta.url)), 'uia-host.ps1');
const GRACE_MS = 5000;

export function createUiaEngine({ powershell = 'powershell.exe' } = {}) {
  let child = null;
  let nextId = 1;
  const pending = new Map();

  function start() {
    child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Mta', '-ExecutionPolicy', 'Bypass', '-File', HOST], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      const waiter = pending.get(reply.id);
      if (!waiter) return;
      pending.delete(reply.id);
      clearTimeout(waiter.timer);
      if (reply.ok) waiter.resolve(reply.data || {});
      else waiter.reject(Object.assign(new Error(reply.error || 'uia error'), { detail: { ms: reply.ms } }));
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('exit', (code) => {
      for (const [, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`uia host exited (${code}) ${stderr.trim()}`.trim()));
      }
      pending.clear();
      child = null;
    });
  }

  function call(op, step) {
    if (!child) start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const limit = (Number(step?.timeout) || 10000) + GRACE_MS;
      const timer = setTimeout(() => {
        pending.delete(id);
        // A hung UIA call (an app that stopped answering) must not block later steps: restart the host.
        child?.kill();
        reject(new Error(`uia host did not answer within ${limit} ms`));
      }, limit);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, op, step }) + '\n');
    });
  }

  return {
    name: 'uia',
    async perform(step) {
      const data = await call(step.action, step);
      return { value: data.value, detail: data.detail ?? data };
    },
    async status() {
      if (process.platform !== 'win32') return { available: false, reason: 'Windows only' };
      try {
        const data = await call('ping', { timeout: 15000 });
        return { available: true, pid: data.pid };
      } catch (err) {
        return { available: false, reason: err.message };
      }
    },
    close() {
      if (child) { child.stdin.end(); child.kill(); child = null; }
    },
  };
}
