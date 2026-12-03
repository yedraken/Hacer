// Manual order (A23): fractional-index keys. A key sorts between its neighbours, so moving a task
// rewrites only that task's file. Keys never end in the lowest digit, so there is always room.
import { createdAt } from './files';
import type { Task } from './types';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
  if (b && b.length > 1) return b.slice(0, 1);
  return DIGITS[da] + midpoint(a.slice(1), null);
}

const valid = (k: string | null | undefined): k is string => !!k && /^[0-9A-Za-z]+$/.test(k) && !k.endsWith('0');

/** A key that sorts after `a` and before `b` (null = open end). */
export function keyBetween(a: string | null | undefined, b: string | null | undefined): string {
  const lo = valid(a) ? a : '';
  const hi = valid(b) ? b : null;
  if (hi !== null && lo >= hi) return midpoint(lo, null); // bad input: just go after a
  return midpoint(lo, hi);
}

/** Rank order: ranked tasks by key (id breaks ties), then unranked ones by creation time. */
export function compareRank(a: Pick<Task, 'rank' | 'id' | 'path'>, b: Pick<Task, 'rank' | 'id' | 'path'>): number {
  const ra = valid(a.rank) ? a.rank : null;
  const rb = valid(b.rank) ? b.rank : null;
  if (ra && rb) return ra < rb ? -1 : ra > rb ? 1 : a.id.localeCompare(b.id);
  if (ra) return -1;
  if (rb) return 1;
  const ca = createdAt(a.id)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const cb = createdAt(b.id)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  return ca !== cb ? cb - ca : a.path.localeCompare(b.path); // newest first, like a paper list
}

/**
 * Key for a task dropped at `index` in `list` (the list as shown, without the moved task).
 * Neighbours without keys get none either; the caller then ranks the visible list first.
 */
export function rankForIndex(list: Pick<Task, 'rank'>[], index: number): string {
  const before = index > 0 ? list[index - 1]?.rank : null;
  const after = list[index]?.rank ?? null;
  return keyBetween(before, after);
}

/** Keys for a whole list in its current order (used once, when a list first gets a manual order). */
export function rankAll(n: number): string[] {
  const out: string[] = [];
  let prev: string | null = null;
  for (let i = 0; i < n; i++) out.push((prev = keyBetween(prev, null)));
  return out;
}

/** Key above the current top, for new tasks. */
export function keyAbove(top: string | null | undefined): string {
  return keyBetween(null, valid(top) ? top : null);
}
