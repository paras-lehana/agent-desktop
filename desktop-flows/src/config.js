// Settings: config.json next to package.json (git-ignored), else config.example.json defaults,
// then DESKTOP_FLOWS_* environment overrides. Relative paths are resolved from the package folder.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULTS = {
  port: 4790,
  flowsDir: 'flows',
  runsDir: join(homedir(), '.desktop-flows', 'runs'),
  engines: ['agent-desktop', 'uia'],
  agentDesktop: {
    binary: '',
    allowUnknownVisibility: true,
    callTimeoutMs: 20000,
  },
  uia: {
    powershell: 'powershell.exe',
  },
  screenOff: {
    settingsPath: '',
  },
};

function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

function abs(p) {
  if (!p) return p;
  const expanded = p.replace(/^~(?=$|[\\/])/, homedir());
  return isAbsolute(expanded) ? expanded : join(PACKAGE_DIR, expanded);
}

export function loadConfig(file) {
  const candidates = file ? [file] : [join(PACKAGE_DIR, 'config.json'), join(PACKAGE_DIR, 'config.example.json')];
  let loaded = {};
  for (const c of candidates) {
    if (existsSync(c)) { loaded = JSON.parse(readFileSync(c, 'utf8')); loaded._file = c; break; }
  }
  const cfg = merge(DEFAULTS, loaded);
  const env = process.env;
  if (env.DESKTOP_FLOWS_PORT) cfg.port = Number(env.DESKTOP_FLOWS_PORT);
  if (env.DESKTOP_FLOWS_ENGINES) cfg.engines = env.DESKTOP_FLOWS_ENGINES.split(',').map((s) => s.trim()).filter(Boolean);
  if (env.DESKTOP_FLOWS_AGENT_DESKTOP) cfg.agentDesktop.binary = env.DESKTOP_FLOWS_AGENT_DESKTOP;
  if (env.DESKTOP_FLOWS_RUNS_DIR) cfg.runsDir = env.DESKTOP_FLOWS_RUNS_DIR;
  cfg.flowsDir = abs(cfg.flowsDir);
  cfg.runsDir = abs(cfg.runsDir);
  cfg.agentDesktop.binary = abs(cfg.agentDesktop.binary);
  cfg.screenOff.settingsPath = abs(cfg.screenOff.settingsPath);
  return cfg;
}
