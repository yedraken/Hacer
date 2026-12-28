// Running timers on this device: what you started, paused or added time to (see core/timers.ts). The ringing
// itself is in scheduler.ts; on Android it's native, so it works with the app closed.
import { platform } from '../adapters/platform';
import { addTime, at, lengthOf, NO_TIMERS, parseTimerRef, pauseTimer, resumeTimer, spentOf, startTimer, stopTimer, timersOf, type Run, type Task, type Timer, type TimerState } from '../core';
import { localDb } from '../storage/db';
import type { Runtime } from './runtime';
import { tasksFromFiles } from './taskService';

const KEY = 'timers';
let state: TimerState = NO_TIMERS;
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

const load = () => (loaded ??= localDb.kv.get<TimerState>(KEY).then((s) => {
  if (s) state = s;
  listeners.forEach((l) => l());
}));

async function change(fn: (s: TimerState) => TimerState): Promise<void> {
  await load();
  state = fn(state);
  listeners.forEach((l) => l());
  window.dispatchEvent(new Event('hacer-timers')); // ring (or stop ringing) straight away
  await localDb.kv.set(KEY, state);
}

export const timers = {
  /** A stable object until something changes, for useSyncExternalStore. */
  get: () => state,
  load,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    void load();
    return () => listeners.delete(l);
  },
  start: (t: Pick<Task, 'id'>, minutes: number) => change((s) => startTimer(s, t.id, minutes)),
  pause: (r: Timer) => change((s) => pauseTimer(s, r)),
  resume: (r: Timer) => change((s) => resumeTimer(s, r)),
  more: (r: Timer, minutes: number, now = Date.now()) => change((s) => addTime(s, r, minutes, now)),
  stop: (key: string) => change((s) => stopTimer(s, key)),

  /** Put one timer back as it was (assistant Undo): null = it wasn't one you'd touched. */
  putBack: (key: string, run: Run | null, stopped: boolean) => change((s) => ({ runs: [...s.runs.filter((r) => r.key !== key), ...(run ? [run] : [])], stopped: [...s.stopped.filter((k) => k !== key), ...(stopped ? [key] : [])] })),

  /** Tick the task off, keeping how long it really took (unless you answered long after it went off). */
  async done(rt: Runtime, r: Timer, now = Date.now()): Promise<void> {
    const spent = spentOf(r, now);
    if (spent >= 1 && (r.left !== undefined || now - r.end < 10 * 60_000)) await rt.service.appendHistory(r.id, { t: now, type: 'focus', minutes: spent });
    const next = await rt.service.setStatus(r.path, 'done');
    // Steps still to do: the task stays open, so the timer has to be stopped by hand.
    if (next?.status !== 'done' && r.phase === 'over') await timers.stop(r.key);
  },
  /** Stop without finishing. What you spent on a timer you started yourself still counts. */
  async quit(rt: Pick<Runtime, 'service'>, r: Timer, now = Date.now()): Promise<void> {
    const spent = spentOf(r, now);
    if (r.byHand && r.phase !== 'over' && spent >= 1) await rt.service.appendHistory(r.id, { t: now, type: 'focus', minutes: spent });
    await timers.stop(r.key);
  },

  /** "Starts by itself" on or off, for one task or a whole day. */
  async auto(rt: Runtime, tasks: Task[], on: boolean): Promise<void> {
    for (const t of tasks) {
      // Its time has already gone: don't go off now.
      const start = t.due_date && t.due_time ? at(t.due_date, t.due_time).getTime() : null;
      if (on && start && start + lengthOf(t) * 60_000 <= Date.now()) await timers.stop(`${t.id}@${start}`);
      await rt.service.update(t.path, { timer: on }, { skipTodayCheck: true });
    }
    if (on) await askToRing();
  },
};

/** Buttons on a timer's notification. `when` is the moment it was pressed (the app may have been closed). */
export async function timerCommand(rt: Runtime, type: string, ref: string, minutes: number, when: number): Promise<void> {
  const r = parseTimerRef(ref);
  if (!r) return;
  await load();
  if (type === 'timerStop') return timers.stop(r.key);
  const t = timersOf(tasksFromFiles(await localDb.files.all()), state, when).find((x) => x.key === r.key);
  if (type === 'done') {
    if (t) await timers.done(rt, t, when);
    else {
      const task = await rt.service.byId(r.id);
      if (task) await rt.service.setStatus(task.path, 'done', false);
    }
  } else if (type === 'timerMore' && t) await timers.more(t, minutes, when);
  else if (type === 'open') {
    const path = t?.path ?? (await rt.service.byId(r.id))?.path;
    if (path) window.dispatchEvent(new CustomEvent('open-task', { detail: path }));
  }
}

/** Ask once for what this device needs to ring on time. */
export async function askToRing(): Promise<void> {
  if (platform === 'web' && typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    const { granted } = await TriageNative.exactAlarmStatus().catch(() => ({ granted: true }));
    if (!granted && confirm('To ring on time, Hacer needs the “Alarms & reminders” permission. Open settings?')) await TriageNative.openExactAlarmSettings();
  }
}

/** A short two-note chime (no sound file needed). */
export function chime(): void {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + i * 0.35 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.35 + 0.6);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.35);
      o.stop(ctx.currentTime + i * 0.35 + 0.7);
    });
    setTimeout(() => void ctx.close(), 1500);
  } catch {
    /* no audio */
  }
}
