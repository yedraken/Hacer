// Focus view (spec §8): Today's tasks within the focus limit, quick wins to pull in, optional Pomodoro.
import { useEffect, useMemo, useRef, useState } from 'react';
import { systemNotify } from '../adapters/notify';
import { showSnackbar } from '../app/events';
import type { TaskService } from '../app/taskService';
import { isOnToday, listView, todayTasks, type Task } from '../core';
import { ICON, Pause, Play, Plus, RotateCcw } from './icons';
import { TaskRow } from './TaskRow';

const FOCUS_MS = 25 * 60_000;
const BREAK_MS = 5 * 60_000;

function chime() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 660;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.2);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 1.3);
  } catch {
    /* audio blocked */
  }
}

export function Pomodoro() {
  const [mode, setMode] = useState<'focus' | 'break'>('focus');
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [left, setLeft] = useState(FOCUS_MS);
  const [, setTick] = useState(0);
  const notified = useRef(false);

  useEffect(() => {
    if (!endsAt) return;
    const t = setInterval(() => {
      const remaining = endsAt - Date.now();
      setTick((n) => n + 1);
      if (remaining <= 0 && !notified.current) {
        notified.current = true;
        setEndsAt(null);
        setLeft(0);
        chime();
        const msg = mode === 'focus' ? 'Pomodoro done. Take a 5-minute break.' : 'Break over. Ready for the next one?';
        showSnackbar({ key: 'pomodoro', message: msg });
        void systemNotify(msg);
      }
    }, 500);
    return () => clearInterval(t);
  }, [endsAt, mode]);

  const remaining = endsAt ? Math.max(0, endsAt - Date.now()) : left;
  const total = mode === 'focus' ? FOCUS_MS : BREAK_MS;
  const mm = String(Math.floor(remaining / 60_000)).padStart(2, '0');
  const ss = String(Math.floor((remaining % 60_000) / 1000)).padStart(2, '0');
  const running = !!endsAt;

  const start = () => {
    notified.current = false;
    const base = remaining > 0 ? remaining : total;
    setEndsAt(Date.now() + base);
  };
  const pause = () => {
    setLeft(remaining);
    setEndsAt(null);
  };
  const switchTo = (m: 'focus' | 'break') => {
    setMode(m);
    setEndsAt(null);
    setLeft(m === 'focus' ? FOCUS_MS : BREAK_MS);
  };

  return (
    <section data-testid="pomodoro" className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border-2 border-ink bg-card px-4 py-3">
      <div className="relative grid size-20 shrink-0 place-items-center">
        <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90" aria-hidden>
          <circle cx="20" cy="20" r="17" fill="none" stroke="var(--rule)" strokeWidth="3" />
          <circle cx="20" cy="20" r="17" fill="none" stroke={mode === 'focus' ? 'var(--pen-red)' : 'var(--hl)'} strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(1 - remaining / total) * 106.8} 106.8`} />
        </svg>
        <span className="font-sans text-[17px] font-semibold tabular-nums text-ink" data-testid="pomodoro-time" aria-live="off">
          {mm}:{ss}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-hand text-[24px] leading-none text-ink">{mode === 'focus' ? 'Focus' : 'Break'}</p>
        <p className="text-[13px] text-pencil">{mode === 'focus' ? '25 minutes on your quick wins, one at a time.' : '5 minutes away from the screen.'}</p>
      </div>
      <div className="flex items-center">
        <button type="button" data-testid="pomodoro-toggle" aria-label={running ? 'Pause' : 'Start'} onClick={running ? pause : start} className="grid size-12 place-items-center rounded-full bg-ink text-paper">
          {running ? <Pause {...ICON} /> : <Play {...ICON} />}
        </button>
        <button type="button" aria-label="Reset" onClick={() => switchTo(mode)} className="grid size-12 place-items-center rounded-full text-ink-soft hover:bg-paper-2">
          <RotateCcw {...ICON} size={18} />
        </button>
        <button type="button" onClick={() => switchTo(mode === 'focus' ? 'break' : 'focus')} className="min-h-12 rounded-full px-3 text-[14px] text-ink-soft hover:bg-paper-2">
          {mode === 'focus' ? 'Break' : 'Focus'}
        </button>
      </div>
    </section>
  );
}

export function TodayView({ tasks, locked, service, focusLimit, pomodoro, onOpen }: { tasks: Task[]; locked: Set<string>; service: TaskService; focusLimit: number; pomodoro: boolean; onOpen: (t: Task) => void }) {
  const today = useMemo(() => todayTasks(tasks), [tasks]);
  const suggestions = useMemo(() => listView(tasks).quick.filter((t) => !isOnToday(t) && !locked.has(t.path)).slice(0, 5), [tasks, locked]);
  const full = today.length >= focusLimit;

  return (
    <div data-testid="today-view">
      {pomodoro && <Pomodoro />}
      <section>
        <h2 className="flex h-12 items-end gap-2 pb-1 pl-1 font-hand text-[26px] leading-none text-ink">
          Today <span className={`font-sans text-[13px] ${full ? 'font-semibold text-pen-red' : 'text-pencil'}`} data-testid="today-count">{today.length} / {focusLimit}</span>
        </h2>
        {today.length === 0 ? (
          <p className="flex h-12 items-center pl-1 text-[15px] text-pencil">Pick up to {focusLimit} things for today. Quick wins are a good start.</p>
        ) : (
          <ul>
            {today.map((t) => (
              <TaskRow key={t.path} task={t} locked={locked.has(t.path)} onOpen={() => onOpen(t)} onComplete={() => void service.setStatus(t.path, 'done')} onDelete={() => void service.remove(t.path)} />
            ))}
          </ul>
        )}
        {full && <p className="px-1 pt-1 text-[13px] text-pencil">Today is full. New tasks go to the backlog until you finish one.</p>}
      </section>
      {suggestions.length > 0 && (
        <section className="mt-6">
          <h2 className="flex h-12 items-end pb-1 pl-1 font-hand text-[22px] leading-none text-ink-soft">Quick wins you could add</h2>
          <ul>
            {suggestions.map((t) => (
              <li key={t.path} className="flex min-h-12 items-center gap-2 pl-1">
                <span className="min-w-0 flex-1 truncate text-[15px] text-ink">{t.title}</span>
                <span className="hl px-2 font-hand text-[19px] font-bold">{t.estimated_minutes}m</span>
                <button type="button" aria-label={`Add ${t.title} to Today`} disabled={full} onClick={() => void service.addToToday(t.path)} className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2 disabled:opacity-30">
                  <Plus {...ICON} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
