// Timers on screen: the strip at the top while anything is counting down, and a task's own timer.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { askToRing, timers } from '../app/timers';
import { at, countdown, hhmm, leftOf, lengthOf, timersOf, type Task, type Timer } from '../core';
import { useApp } from './ctx';
import { Hourglass, ICON, Pause, Play } from './icons';
import { chip, note } from './kit';

/** Every timer now, counting while something runs. */
export function useTimers(tasks?: Task[]): Timer[] {
  const { allTasks } = useApp();
  const state = useSyncExternalStore(timers.subscribe, timers.get);
  const list = tasks ?? allTasks;
  const [, tick] = useState(0);
  const now = timersOf(list, state);
  // Every second while one counts down; otherwise just often enough to notice the next start.
  const busy = now.some((r) => r.phase === 'running');
  const next = Math.min(...now.filter((r) => r.phase === 'waiting').map((r) => r.start));
  const armed = now.length > 0;
  useEffect(() => {
    if (!armed) return;
    const wait = busy ? 1000 : Math.min(30_000, Math.max(250, next - Date.now()));
    const t = setInterval(() => tick((x) => x + 1), wait);
    const back = () => tick((x) => x + 1);
    document.addEventListener('visibilitychange', back);
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', back));
  }, [busy, armed, next]);
  return now;
}

const small = 'min-h-11 rounded-md px-3 text-[14px] font-medium';
const plain = `${small} text-ink-soft hover:bg-paper-2`;

function TimerButtons({ r }: { r: Timer }) {
  const { rt } = useApp();
  const over = r.phase === 'over';
  const done = (
    <button type="button" className={over ? `${small} bg-ink text-paper` : plain} onClick={() => void timers.done(rt, r)}>
      Done
    </button>
  );
  return (
    <div className="mt-1 flex flex-wrap gap-1" data-testid="timer-buttons">
      {over && done}
      {!over && (
        <button type="button" className={`${plain} flex items-center gap-1`} onClick={() => void (r.phase === 'paused' ? timers.resume(r) : timers.pause(r))}>
          {r.phase === 'paused' ? <Play {...ICON} size={16} /> : <Pause {...ICON} size={16} />}
          {r.phase === 'paused' ? 'Carry on' : 'Pause'}
        </button>
      )}
      <button type="button" className={plain} onClick={() => void timers.more(r, over ? 10 : 5)}>
        +{over ? 10 : 5} min
      </button>
      {!over && done}
      <button type="button" className={plain} onClick={() => void timers.quit(rt, r)}>
        Stop
      </button>
    </div>
  );
}

const Bar = ({ r }: { r: Timer }) => (
  <span className="block h-1 overflow-hidden rounded-full bg-paper-2">
    <span className={`block h-full rounded-full ${r.phase === 'over' ? 'bg-pen-red' : 'bg-ink'}`} style={{ width: `${Math.min(100, (1 - leftOf(r) / r.total) * 100)}%` }} />
  </span>
);
const clock = (r: Timer) => (r.phase === 'over' ? 'Time’s up' : countdown(leftOf(r)));

/** Everything that's counting down, on every screen. One is open with its buttons; tap another to open that. */
export function TimerStrip() {
  const { openTask } = useApp();
  const all = useTimers();
  const list = all.filter((r) => r.phase !== 'waiting');
  const [picked, setPicked] = useState<string | null>(null);
  if (!list.length) return null;
  const open = list.find((r) => r.key === picked) ?? list[0]; // the one that's over, or ends first
  return (
    <section aria-label="Timers" data-testid="timers" className="mb-3 flex flex-col gap-2 rounded-xl border border-rule bg-card px-3 py-2 shadow-sm">
      {list.map((r) => (
        <div key={r.key} data-testid="timer" data-phase={r.phase}>
          <button type="button" className="flex min-h-10 w-full items-center gap-3 text-left" aria-expanded={r === open} aria-label={`${r.title}, ${clock(r)}${r.phase === 'paused' ? ', paused' : ''}`} onClick={() => (r === open ? openTask(r.path) : setPicked(r.key))}>
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-ink">{r.title}</span>
            {r.phase === 'paused' && <span className="text-[13px] text-pencil">Paused</span>}
            <span className={`shrink-0 text-[18px] font-semibold tabular-nums ${r.phase === 'over' ? 'text-pen-red' : r.phase === 'paused' ? 'text-pencil' : 'text-ink'}`}>{clock(r)}</span>
          </button>
          <Bar r={r} />
          {r === open && <TimerButtons r={r} />}
        </div>
      ))}
    </section>
  );
}

/** In task details: start one now, or let it start by itself. */
export function TaskTimer({ task: t }: { task: Task }) {
  const { rt } = useApp();
  const one = useMemo(() => [t], [t]);
  const r = useTimers(one).find((x) => x.phase !== 'waiting');
  const timed = !!t.due_date && !!t.due_time;
  const ends = timed ? hhmm(new Date(at(t.due_date!, t.due_time).getTime() + lengthOf(t) * 60_000)) : '';
  return (
    <div className="flex flex-col gap-2" data-testid="task-timer">
      {r ? (
        <div className="rounded-lg border border-rule bg-card px-3 py-2">
          <p className="text-[24px] font-semibold tabular-nums text-ink">{clock(r)}</p>
          <Bar r={r} />
          <TimerButtons r={r} />
        </div>
      ) : (
        t.status !== 'done' && (
          <div className="flex flex-wrap gap-1">
            <button type="button" className={`${chip(false)} flex items-center gap-1`} onClick={() => void timers.start(t, lengthOf(t)).then(askToRing)}>
              <Play {...ICON} size={15} /> Start {lengthOf(t)} min now
            </button>
            {(timed || t.timer) && (
              <button type="button" aria-pressed={!!t.timer} className={`${chip(!!t.timer)} flex items-center gap-1`} onClick={() => void timers.auto(rt, [t], !t.timer)}>
                <Hourglass {...ICON} size={15} /> Starts by itself
              </button>
            )}
          </div>
        )
      )}
      {!r && t.status !== 'done' && (
        <p className={note}>{t.timer && timed ? `Counts down from ${t.due_time} and goes off at ${ends}.` : timed ? 'Counts down on your lock screen and goes off when time’s up.' : 'Give it a date and time and it can start by itself.'}</p>
      )}
    </div>
  );
}
