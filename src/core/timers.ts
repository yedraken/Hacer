// Timers: a task with a time can start by itself, count down and go off when its time is up. Several can run
// at once. A timer nobody has touched is worked out from the task (day, time, length), so moving the task
// moves the timer. Once you pause it, add time or start one by hand it's a "run", kept on this device.
import { at } from './dates';
import type { Task } from './types';

const MIN = 60_000;
/** "Time's up" stays this long if you don't answer it. */
export const OVER_FOR = 60 * MIN;

/** Real length in minutes: the exact one if it has one, else its size. */
export const lengthOf = (t: Pick<Task, 'estimated_minutes' | 'duration'>): number => t.duration ?? t.estimated_minutes;

export interface Run {
  /** "<task id>@<when it was due to start>": the same timer keeps its key when you pause or add time. */
  key: string;
  id: string;
  start: number;
  end: number;
  /** Paused with this many ms to go. */
  left?: number;
  /** Everything it was given, added time included (ms). */
  total: number;
  byHand?: boolean;
}
export interface TimerState {
  runs: Run[];
  /** Keys of timers you stopped, so the task doesn't start them again. */
  stopped: string[];
}
export const NO_TIMERS: TimerState = { runs: [], stopped: [] };

export interface Timer extends Run {
  path: string;
  title: string;
  phase: 'waiting' | 'running' | 'paused' | 'over';
}

export const timerRef = (key: string) => `timer:${key}`;
export function parseTimerRef(s: string): { key: string; id: string } | null {
  const m = /^timer:((.+)@\d+)$/.exec(s);
  return m ? { key: m[1], id: m[2] } : null;
}

const phaseOf = (r: Run, now: number): Timer['phase'] => (r.left !== undefined ? 'paused' : now < r.start ? 'waiting' : now < r.end ? 'running' : 'over');

/** Every timer that's waiting, running, paused or has just gone off. Soonest to end first; paused ones last. */
export function timersOf(tasks: Task[], state: TimerState, now = Date.now()): Timer[] {
  const out: Timer[] = [];
  const runs = new Map(state.runs.map((r) => [r.key, r]));
  const stopped = new Set(state.stopped);
  for (const t of tasks) {
    if (t.status === 'done') continue;
    const mine: Run[] = state.runs.filter((r) => r.id === t.id);
    if (t.timer && t.due_date && t.due_time) {
      const start = at(t.due_date, t.due_time).getTime();
      const key = `${t.id}@${start}`;
      const total = lengthOf(t) * MIN;
      if (!runs.has(key) && !stopped.has(key)) mine.push({ key, id: t.id, start, end: start + total, total });
    }
    for (const r of mine) {
      const phase = phaseOf(r, now);
      if (phase === 'over' && now - r.end >= OVER_FOR) continue;
      out.push({ ...r, path: t.path, title: t.title, phase });
    }
  }
  const order = (r: Timer) => (r.left !== undefined ? Infinity : r.end);
  return out.sort((a, b) => (order(a) === order(b) ? a.title.localeCompare(b.title) : order(a) - order(b)));
}

/** ms to go (0 once it's over). */
export const leftOf = (r: Run, now = Date.now()): number => Math.max(0, r.left ?? r.end - Math.max(now, r.start));
/** Minutes really spent on it so far, pauses not counted. */
export const spentOf = (r: Run, now = Date.now()): number => Math.round((r.total - leftOf(r, now)) / MIN);

/** Save a changed timer, forgetting ones that ended long ago. */
function put(state: TimerState, r: Run, now: number): TimerState {
  const { key, id, start, end, left, total, byHand } = r;
  const run: Run = { key, id, start, end, total, ...(left !== undefined ? { left } : {}), ...(byHand ? { byHand } : {}) };
  return { stopped: state.stopped, runs: [...state.runs.filter((x) => x.key !== key && (x.left !== undefined || now - x.end < OVER_FOR)), run] };
}

export function startTimer(state: TimerState, id: string, minutes: number, now = Date.now()): TimerState {
  const total = minutes * MIN;
  return put({ ...state, runs: state.runs.filter((r) => !(r.id === id && r.byHand)) }, { key: `${id}@${now}`, id, start: now, end: now + total, total, byHand: true }, now);
}
export const pauseTimer = (state: TimerState, r: Run, now = Date.now()): TimerState => (r.left !== undefined ? state : put(state, { ...r, left: leftOf(r, now) }, now));
export const resumeTimer = (state: TimerState, r: Run, now = Date.now()): TimerState => (r.left === undefined ? state : put(state, { ...r, left: undefined, start: Math.min(r.start, now), end: now + r.left }, now));
/** More time. Once it has gone off, that's from now. */
export function addTime(state: TimerState, r: Run, minutes: number, now = Date.now()): TimerState {
  const ms = minutes * MIN;
  return put(state, { ...r, total: r.total + ms, ...(r.left !== undefined ? { left: r.left + ms } : { end: Math.max(r.end, now) + ms }) }, now);
}
export const stopTimer = (state: TimerState, key: string): TimerState => ({ runs: state.runs.filter((r) => r.key !== key), stopped: [...state.stopped.filter((k) => k !== key), key].slice(-200) });

/** "4:05", "1:02:09" */
export function countdown(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// ---------- laying out a day ----------

/** Things that overlap go side by side: which lane each is in, and how many lanes its group needs. */
export function lanes(items: { start: number; end: number }[]): { lane: number; of: number }[] {
  const out = items.map(() => ({ lane: 0, of: 1 }));
  const order = items.map((_, i) => i).sort((a, b) => items[a].start - items[b].start || items[b].end - items[a].end || a - b);
  let group: number[] = [];
  let ends: number[] = []; // when each lane is free again
  const close = () => {
    for (const i of group) out[i].of = ends.length;
    group = [];
    ends = [];
  };
  for (const i of order) {
    if (ends.length && ends.every((e) => e <= items[i].start)) close();
    let lane = ends.findIndex((e) => e <= items[i].start);
    if (lane < 0) lane = ends.length;
    ends[lane] = items[i].end;
    out[i].lane = lane;
    group.push(i);
  }
  close();
  return out;
}

/**
 * A tap on an empty bit of a day, in minutes since midnight: a slot that fills the gap when it's a short one,
 * else half an hour from the nearest quarter.
 */
export function gapAt(items: { start: number; end: number }[], tapped: number): { start: number; length: number } {
  const before = Math.max(0, ...items.filter((x) => x.end <= tapped).map((x) => x.end));
  const after = Math.min(24 * 60, ...items.filter((x) => x.start > tapped).map((x) => x.start));
  if (before > 0 && after < 24 * 60 && after - before <= 60) return { start: before, length: after - before };
  const start = Math.max(before, Math.min(Math.floor(tapped / 15) * 15, 24 * 60 - 15));
  return { start, length: Math.max(5, Math.min(30, after - start)) };
}
