// Screen Off integration: read/write its [Aura] Engines and FlowsCli settings (settings.ini).
// Only these two keys are touched; every other line, comment and line ending is kept.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ENGINES } from './actions.js';

const KEYS = ['Engines', 'FlowsCli'];

function parseSection(text, section) {
  const values = {};
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) { inside = header[1].toLowerCase() === section.toLowerCase(); continue; }
    if (!inside) continue;
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*=(.*)$/);
    if (kv) values[kv[1]] = kv[2].trim();
  }
  return values;
}

export function setIniValue(text, section, key, value) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].match(/^\s*\[([^\]]+)\]\s*$/);
    if (!header) continue;
    if (start >= 0) { end = i; break; }
    if (header[1].toLowerCase() === section.toLowerCase()) start = i;
  }
  if (start < 0) {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('');
    lines.push(`[${section}]`, `${key}=${value}`, '');
    return lines.join(eol);
  }
  for (let i = start + 1; i < end; i++) {
    if (new RegExp(`^\\s*${key}\\s*=`, 'i').test(lines[i])) { lines[i] = `${key}=${value}`; return lines.join(eol); }
  }
  // Insert after the last non-blank line of the section.
  let at = end;
  while (at - 1 > start && lines[at - 1].trim() === '') at--;
  lines.splice(at, 0, `${key}=${value}`);
  return lines.join(eol);
}

export function readScreenOff(path) {
  if (!path) return { configured: false, reason: 'screenOff.settingsPath is not set in config.json' };
  if (!existsSync(path)) return { configured: false, reason: `settings file not found: ${path}` };
  const aura = parseSection(readFileSync(path, 'utf8'), 'Aura');
  return {
    configured: true,
    path,
    method: aura.Method || '',
    engines: aura.Engines || 'uia',
    flows_cli: aura.FlowsCli || '',
  };
}

export function writeScreenOff(path, { engines, flows_cli }) {
  const current = readScreenOff(path);
  if (!current.configured) throw new Error(current.reason);
  let text = readFileSync(path, 'utf8');
  if (engines !== undefined) {
    const list = String(engines).split(',').map((s) => s.trim()).filter(Boolean);
    if (!list.length || list.some((e) => !ENGINES.includes(e)) || new Set(list).size !== list.length) {
      throw new Error(`engines must be a comma list of ${ENGINES.join(', ')}`);
    }
    text = setIniValue(text, 'Aura', KEYS[0], list.join(','));
  }
  if (flows_cli !== undefined) text = setIniValue(text, 'Aura', KEYS[1], String(flows_cli).trim());
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return readScreenOff(path);
}
