// Field-by-field merge of two edits of the same Markdown task file, against the version both
// started from. Each top-level YAML key and the body merge on their own, so "phone changed the
// date, laptop ticked a step" keeps both. Only a true clash on the same field picks a side: the
// side whose `updated` is newer.

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Top-level keys with their full text (multi-line lists and blocks stay with their key). */
function blocks(yaml: string): Map<string, string> {
  const out = new Map<string, string>();
  let key: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (key !== null) out.set(key, buf.join('\n'));
  };
  for (const line of yaml.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_-]+):/.exec(line);
    if (m && !/^\s/.test(line)) {
      flush();
      key = m[1];
      buf = [line];
    } else if (key !== null) buf.push(line);
    else {
      // Text before the first key (comments): keep under an empty key.
      key = '';
      buf = [line];
    }
  }
  flush();
  return out;
}

function split(text: string): { fm: Map<string, string>; body: string; ok: boolean } {
  const m = FM.exec(text);
  return m ? { fm: blocks(m[1]), body: m[2], ok: true } : { fm: new Map(), body: text, ok: false };
}

const updatedOf = (fm: Map<string, string>) => (/^updated:\s*["']?([^"'\n]+)/.exec(fm.get('updated') ?? '')?.[1] ?? '').trim();

/** "- [ ] step" ⇄ "- [x] step"; null for any other line. */
const flipped = (l: string): string | null => (/^\s*- \[ \] /.test(l) ? l.replace('[ ]', '[x]') : /^\s*- \[x\] /i.test(l) ? l.replace(/\[x\]/i, '[ ]') : null);

/** Line merge: theirs' additions and removals applied to ours, new lines placed after their neighbour. */
function mergeLines(base: string, ours: string, theirs: string): string {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  const b = base.split('\n');
  const t = theirs.split('\n');
  // A step they ticked (or unticked) changes where it is, so the steps keep their order.
  const o = ours.split('\n').map((l) => {
    const other = flipped(l);
    return other && b.includes(l) && !t.includes(l) && t.includes(other) && !b.includes(other) ? other : l;
  });
  const inBase = new Set(b);
  const inTheirs = new Set(t);
  // Lines they removed (in base, gone from theirs) go from ours too.
  const result = o.filter((l) => !(inBase.has(l) && !inTheirs.has(l) && l.trim() !== ''));
  // Lines they added go in after the nearest earlier line we still have.
  for (let i = 0; i < t.length; i++) {
    const l = t[i];
    if (inBase.has(l) || result.includes(l)) continue;
    // The same step, ticked in one of them only: one step, ticked.
    const twin = flipped(l);
    if (twin && !inBase.has(twin) && !inTheirs.has(twin) && result.includes(twin)) {
      if (/^\s*- \[x\]/i.test(l)) result[result.indexOf(twin)] = l;
      continue;
    }
    const next = t.slice(i + 1).find((x) => x.trim() && result.includes(x));
    let at = next !== undefined ? result.indexOf(next) : result.length;
    for (let j = i - 1; j >= 0; j--) {
      const k = result.lastIndexOf(t[j]);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    result.splice(at, 0, l);
  }
  return result.join('\n');
}

/**
 * Merge `ours` and `theirs`, both edited from `base`. With no base (unknown, e.g. a Dropbox
 * "conflicted copy"), fields that differ come from whichever file was updated more recently and
 * body lines from both are kept. Tied completion conflicts favour the completed copy.
 */
export function merge3(base: string | null, ours: string, theirs: string): string {
  if (ours === theirs) return ours;
  const O = split(ours);
  const T = split(theirs);
  if (!O.ok || !T.ok) return mergeLines(base ?? '', ours, theirs);
  const B = base !== null ? split(base) : null;
  const theirsNewer = updatedOf(T.fm) > updatedOf(O.fm);
  // A concurrent scheduling edit changes pipeline_state too. Taking it from
  // the open copy would make applyExternalPipelines reopen a completed task.
  // With no shared version, prefer completion unless the open edit is newer.
  const done = (fm: Map<string, string>) => /^status:\s*["']?done["']?\s*$/i.test(fm.get('status') ?? '');
  let completion: Map<string, string> | undefined;
  if (O.fm.has('status') && T.fm.has('status') && done(O.fm) !== done(T.fm)) {
    const closed = done(O.fm) ? O.fm : T.fm;
    const open = closed === O.fm ? T.fm : O.fm;
    if (B) completion = done(B.fm) ? open : closed;
    else completion = updatedOf(open) > updatedOf(closed) ? open : closed;
  }
  const keys = [...O.fm.keys(), ...[...T.fm.keys()].filter((k) => !O.fm.has(k))];
  const out: string[] = [];
  for (const k of keys) {
    const o = O.fm.get(k);
    const t = T.fm.get(k);
    const b = B?.fm.get(k);
    let v: string | undefined;
    if (completion && (k === 'status' || k === 'completed_at' || k === 'pipeline_state')) v = completion.get(k);
    else if (o === t) v = o;
    else if (k === 'updated') v = theirsNewer ? t : o;
    else if (B && o === b) v = t; // only they changed it (or removed it)
    else if (B && t === b) v = o; // only we changed it
    else v = theirsNewer ? (t ?? o) : (o ?? t); // both changed: the newer edit
    if (v !== undefined) out.push(v);
  }
  const body = B ? mergeLines(B.body, O.body, T.body) : mergeLines('', O.body, T.body);
  return `---\n${out.join('\n')}\n---\n${body}`;
}

/** Dropbox desktop clients name clashes "Task (Ana's conflicted copy 2026-12-04).md". */
export const CONFLICT_COPY = /\s*\([^()]*conflicted copy[^()]*\)(?=(\.[^./]+)*$)/i;
export const originalOfConflict = (path: string): string | null => (CONFLICT_COPY.test(path) ? path.replace(CONFLICT_COPY, '') : null);
