// The two nested YAML shapes round 3 needs (S20 chips, S25 habits), in block style:
//   chips:                      habits:
//     - type: "contact"           workout: true
//       name: "Sarah"             read_pages: 15
export type Scalar = string | number | boolean | null;

function unq(v: string): Scalar {
  // A comment starts at " #", unless that's inside the quotes.
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?:#.*)?$/.exec(v.trim());
  const s = quoted ? quoted[1] : v.trim().replace(/\s+#.*$/, '');
  if (/^".*"$/.test(s)) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  if (s === 'true' || s === 'yes') return true;
  if (s === 'false' || s === 'no') return false;
  if (s === 'null' || s === '~' || s === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

/** Indented lines under a top-level `key:`. */
export function blockOf(yamlSrc: string, key: string): string[] {
  const lines = yamlSrc.split(/\r?\n/);
  const i = lines.findIndex((l) => new RegExp(`^${key}\\s*:\\s*$`).test(l));
  if (i < 0) return [];
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (l.trim() && !/^(\s|-)/.test(l)) break;
    if (l.trim()) out.push(l);
  }
  return out;
}

export function parseMapBlock(lines: string[]): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  for (const l of lines) {
    const m = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(l);
    if (m) out[m[1]] = unq(m[2]);
  }
  return out;
}

export function parseListOfMaps(lines: string[]): Record<string, Scalar>[] {
  const out: Record<string, Scalar>[] = [];
  let cur: Record<string, Scalar> | null = null;
  for (const l of lines) {
    const item = /^\s*-\s+(.*)$/.exec(l);
    const body = item ? item[1] : l;
    if (item) out.push((cur = {}));
    const m = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(body);
    if (m && cur) cur[m[1]] = unq(m[2]);
  }
  return out;
}

const q = (v: Scalar) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

export function dumpMap(key: string, map: Record<string, Scalar>): string[] {
  const keys = Object.keys(map);
  if (!keys.length) return [];
  return [`${key}:`, ...keys.map((k) => `  ${k}: ${q(map[k])}`)];
}

export function dumpListOfMaps(key: string, list: Record<string, Scalar>[]): string[] {
  if (!list.length) return [];
  const out = [`${key}:`];
  for (const m of list) {
    const ks = Object.keys(m).filter((k) => m[k] !== null && m[k] !== undefined);
    ks.forEach((k, i) => out.push(`${i === 0 ? '  - ' : '    '}${k}: ${q(m[k])}`));
  }
  return out;
}
