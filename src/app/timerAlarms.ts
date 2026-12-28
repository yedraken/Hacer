// Makes timers go off. Android: handed to native code, which counts down on the lock screen and rings with
// the app closed. Windows: the app lives in the tray, so it rings from here. Web: while a tab is open.
import { platform } from '../adapters/platform';
import { countdown, hhmm, leftOf, timerRef, timersOf, type Task, type Timer } from '../core';
import { localDb } from '../storage/db';
import { settings } from './settings';
import { reminderTasks, tasksFromFiles } from './taskService';
import { chime, timers } from './timers';

const HORIZON = 8 * 86_400_000;
/** Woken late (a sleeping laptop): still ring if it went off this recently. */
const LATE = 10 * 60_000;
/** Look again at least this often: a timer days away needs waking for, even if nothing else happens. */
const RECHECK = 60 * 60_000;

export type Announce = (o: { id: string; title: string; body: string; kind: 'timer' | 'timerStart'; path: string; looping: boolean; hide: boolean }) => Promise<void>;

export function startTimerAlarms(announce: Announce): void {
  let waiting: ReturnType<typeof setTimeout>[] = [];
  let ringing: ReturnType<typeof setInterval> | null = null;
  const seen = new Set<string>(); // "start:<key>" / "end:<key>@<end>" already announced here
  let first = true;
  let queue: Promise<void> = Promise.resolve();

  const mine = async (): Promise<Timer[]> => {
    await timers.load();
    const files = await localDb.files.all();
    let tasks: Task[] = tasksFromFiles(files);
    // "Reminders: only this device's tasks" goes for timers that start by themselves, not ones started here.
    if (settings.get().reminders.scope === 'mine') {
      const here = new Set(reminderTasks(files, 'mine', settings.get().deviceId).map((t) => t.id));
      tasks = tasks.map((t) => (here.has(t.id) ? t : { ...t, timer: false }));
    }
    return timersOf(tasks, timers.get()).filter((r) => r.start < Date.now() + HORIZON);
  };

  const arm = async () => {
    const list = await mine();
    const { timerRing: looping, reminders } = settings.get();
    const hide = reminders.hideOnLockScreen;
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      const items = list.filter((r) => r.phase !== 'paused').slice(0, 100).map((r) => ({ ref: timerRef(r.key), path: r.path, title: r.title, start: r.start, end: r.end }));
      await TriageNative.scheduleTimers({ items, ring: looping, hideOnLockScreen: hide }).catch(() => {});
      return;
    }
    waiting.forEach(clearTimeout);
    waiting = [];
    const now = Date.now();
    for (const r of list) {
      const started = `start:${r.key}`;
      const ended = `end:${r.key}@${r.end}`;
      if (r.phase === 'waiting') {
        if (r.start - now < 86_400_000) waiting.push(setTimeout(() => void go(), r.start - now + 20));
        continue;
      }
      if (r.phase === 'running') {
        waiting.push(setTimeout(() => void go(), Math.min(r.end - now + 20, 86_400_000)));
        // Say so when it starts, not when the app opens half-way through.
        if (!seen.has(started) && !r.byHand && !first && now - r.start < LATE) await announce({ id: `ts-${r.id}`, title: r.title, body: `Started · ${countdown(leftOf(r, now))} · until ${hhmm(new Date(r.end))}`, kind: 'timerStart', path: timerRef(r.key), looping: false, hide });
        seen.add(started);
      }
      if (r.phase === 'over' && !seen.has(ended)) {
        seen.add(ended);
        if (now - r.end < LATE) {
          chime();
          await announce({ id: `te-${r.id}`, title: `Time’s up: ${r.title}`, body: 'Done, or a bit longer?', kind: 'timer', path: timerRef(r.key), looping, hide });
        }
      }
    }
    waiting.push(setTimeout(() => void go(), RECHECK));
    first = false;
    // In a browser there's no looping alarm sound, so chime until it's answered (two minutes at most).
    const loud = looping && platform === 'web' && list.some((r) => r.phase === 'over' && now - r.end < 120_000);
    if (loud && !ringing) ringing = setInterval(() => (chime(), void go()), 4000);
    else if (!loud && ringing) {
      clearInterval(ringing);
      ringing = null;
    }
  };
  // One at a time, so nothing is announced twice.
  const go = () => (queue = queue.then(arm).catch(() => {}));

  let soon: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    if (soon) clearTimeout(soon);
    soon = setTimeout(() => void go(), 700);
  };
  localDb.files.subscribe(later);
  settings.subscribe(later);
  window.addEventListener('hacer-timers', () => void go());
  // Computers that slept don't run their timers on time: look again on return.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void go());
}
