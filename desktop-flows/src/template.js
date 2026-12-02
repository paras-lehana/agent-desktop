// {{name}} placeholders in any string of a step are replaced by params (flow defaults < caller values)
// and by values an earlier "extract" step stored. An unknown placeholder is an error, never "".

export function fill(value, vars, where = 'step') {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => {
      if (!(key in vars)) throw new Error(`${where}: no value for {{${key}}}`);
      return String(vars[key]);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars, where));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = fill(v, vars, where);
    return out;
  }
  return value;
}
