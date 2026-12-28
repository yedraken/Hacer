// The rest of today: what's left, what fits, what can wait (evening card, or any time today is too full),
// and a word about tasks you keep putting off. The numbers come from core/pace.ts.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { cardStore } from '../app/cards';
import { archivedFromFiles } from '../app/taskService';
import { lengthOf, addDays, at, completionTime, minutesLeft, nextRoomyDay, openToday, paceSamples, parseYmd, partAt, partTime, planRest, putOff, spell, timeSpent, todayStr, typicalDay, usualTime, whenLabel, ymd, type CalendarBusy, type Task } from '../core';
import { localDb } from '../storage/db';
import { useApp } from './ctx';
import { HabitsLeft } from './Habits';
import { useSettings } from './hooks';
import { Sheet, btn, ghost, input, note } from './kit';

const card = 'mb-2 flex flex-col gap-2 rounded-lg border border-rule bg-[color-mix(in_srgb,var(--hl)_18%,var(--card))] p-3 shadow-sm';
const act = 'min-h-11 rounded-md px-3 text-[14px] font-medium';
const primary = `${act} bg-ink text-paper`;
const quiet = `${act} text-ink hover:bg-paper-2`;

const dayName = (d: string) => {
  const n = Math.round((parseYmd(d).getTime() - parseYmd(todayStr()).getTime()) / 86_400_000);
  return n === 1 ? 'Tomorrow' : parseYmd(d).toLocaleDateString(undefined, { weekday: 'long' });
};

/** How long things really take you, from the history of finished (and archived) tasks. */
export function usePace() {
  const { files, allTasks, logs } = useApp();
  const { learnTimes } = useSettings();
  const all = useMemo(() => (learnTimes ? [...allTasks, ...archivedFromFiles(files)] : []), [learnTimes, allTasks, files]);
  const samples = useMemo(() => paceSamples(all, logs), [all, logs]);
  const typical = useMemo(() => typicalDay(all, logs), [all, logs]);
  const usual = useCallback((t: Task) => usualTime(t, samples), [samples]);
  const minutesOf = useCallback((t: Task) => usualTime(t, samples)?.minutes ?? lengthOf(t), [samples]);
  return { typical, usual, minutesOf };
}

/** True until tomorrow once you've said "not now". */
function useHiddenToday(name: string): [boolean | null, () => void] {
  const key = `${name}-${todayStr()}`;
  const [hidden, setHidden] = useState<boolean | null>(null);
  useEffect(() => void localDb.kv.get<boolean>(key).then((v) => setHidden(!!v)), [key]);
  return [hidden, () => (setHidden(true), void localDb.kv.set(key, true))];
}

const bedtime = (now: Date) => partAt(ymd(now), 'before_bed');

// ---------- too much planned ----------

export function LoadCard({ now, busy }: { now: Date; busy: CalendarBusy[] }) {
  const { tasks, locked, logs } = useApp();
  const { typical, minutesOf } = usePace();
  const { eveningPlan } = useSettings();
  const [hidden, hide] = useHiddenToday('loadHidden');
  const [open, setOpen] = useState(false);
  const mine = openToday(tasks, locked, now);
  const planned = mine.reduce((s, t) => s + minutesOf(t), 0);
  const clock = minutesLeft(now, bedtime(now), busy);
  const done = tasks.filter((t) => t.status === 'done' && completionTime(t, logs.get(t.id))?.toDateString() === now.toDateString()).reduce((s, t) => s + (timeSpent(logs.get(t.id) ?? []) ?? t.estimated_minutes), 0);
  const usually = typical === null ? null : Math.max(0, typical - done);
  const room = usually === null ? clock : Math.min(clock, usually);
  const over = mine.length > 1 && planned > room * 1.15 && planned - room >= 20;
  // From then on it's the evening plan's job, also once you've answered that.
  const later = eveningPlan.on && now >= at(ymd(now), eveningPlan.time);
  if (hidden !== false || later || (!over && !open)) return null;
  return (
    <>
      {over && (
        <div className={card} data-testid="load-card">
          <p className="text-[15px] text-ink">
            <b>About {spell(planned)} planned.</b>{' '}
            {usually !== null && usually < clock ? `You usually get through about ${spell(typical!)} in a day${done ? `, and you’ve done ${spell(done)}` : ''}.` : `There’s ${spell(clock)} free before ${partTime('before_bed')}.`}
          </p>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={primary} onClick={() => setOpen(true)}>
              See what can wait
            </button>
            <button type="button" className={quiet} onClick={hide}>
              It’s fine
            </button>
          </div>
        </div>
      )}
      {open && <DayPlanSheet now={now} busy={busy} atMost={usually} onClose={() => setOpen(false)} />}
    </>
  );
}

// ---------- the evening plan ----------

export function EveningCard({ now, busy }: { now: Date; busy: CalendarBusy[] }) {
  const { tasks, locked } = useApp();
  const { minutesOf } = usePace();
  const [open, setOpen] = useState(false);
  const plan = planRest({ tasks, locked, now, until: bedtime(now), busy, minutesOf, limit: Infinity });
  const count = plan.keep.length + plan.wait.length;
  const dismiss = () => {
    void localDb.kv.set(`eveningDone-${todayStr()}`, true);
    void cardStore.remove(`evening-${todayStr()}`);
  };
  useEffect(() => {
    if (!count && !open) dismiss();
  }, [count, open]);
  if (!count && !open) return null;
  const canWait = plan.wait.filter((w) => w.to).length;
  return (
    <>
      <div className={card} data-testid="evening-card">
        <p className="text-[15px] text-ink">
          <b>
            {count} {count === 1 ? 'thing' : 'things'} left, {spell(plan.left)} before bed.
          </b>{' '}
          {canWait ? `${plan.keep.length ? `${plan.keep.length} ${plan.keep.length === 1 ? 'fits' : 'fit'}, ` : ''}${canWait} can wait.` : 'It all fits.'}
        </p>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={primary} onClick={() => setOpen(true)}>
            Plan my evening
          </button>
          <button type="button" className={quiet} onClick={dismiss}>
            Leave it
          </button>
        </div>
      </div>
      {open && <DayPlanSheet evening now={now} busy={busy} onClose={() => setOpen(false)} />}
    </>
  );
}

export function DayPlanSheet({ now, busy, atMost = null, evening, onClose }: { now: Date; busy: CalendarBusy[]; atMost?: number | null; evening?: boolean; onClose: () => void }) {
  const { rt, tasks, locked, s, openTask } = useApp();
  const { minutesOf } = usePace();
  // Worked out once when it opens, so rows don't jump about under your finger.
  const [plan] = useState(() => planRest({ tasks, locked, now, until: bedtime(now), busy, minutesOf, limit: Math.max(3, s.focusLimit), atMost }));
  const [to, setTo] = useState<Map<string, string>>(() => new Map(plan.wait.filter((w) => w.to).map((w) => [w.task.path, w.to!])));
  const all = [...plan.keep, ...plan.wait.map((w) => w.task)].map((t) => tasks.find((x) => x.id === t.id) ?? t).filter((t) => t.status !== 'done');
  const staying = all.filter((t) => !to.has(t.path));
  const waiting = all.filter((t) => to.has(t.path));
  const used = staying.reduce((sum, t) => sum + minutesOf(t), 0);
  const days = Array.from({ length: 7 }, (_, i) => ymd(addDays(now, i + 1)));
  const move = (t: Task, day: string | null) =>
    setTo((m) => {
      const next = new Map(m);
      if (day) next.set(t.path, day);
      else next.delete(t.path);
      return next;
    });
  const wait = (t: Task) => {
    const load = new Map<string, number>();
    for (const x of tasks) if (x.status !== 'done' && x.due_date) load.set(x.due_date, (load.get(x.due_date) ?? 0) + 1);
    for (const d of to.values()) load.set(d, (load.get(d) ?? 0) + 1);
    move(t, nextRoomyDay(load, Math.max(3, s.focusLimit), now));
  };
  const accept = async () => {
    await rt.service.applyDayPlan(waiting.map((t) => ({ path: t.path, to: to.get(t.path)! })), !!evening);
    if (evening) await cardStore.remove(`evening-${todayStr()}`);
    onClose();
  };
  const row = (t: Task, right: React.ReactNode) => (
    <li key={t.path} className="flex min-h-14 items-center gap-2 border-b border-rule/70">
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openTask(t)}>
        <span className="block truncate text-[16px] text-ink">{t.title}</span>
        <span className="block text-[13px] text-pencil">{[whenLabel(t), spell(minutesOf(t)), t.recurrence ? 'repeats' : ''].filter(Boolean).join(' · ')}</span>
      </button>
      {right}
    </li>
  );
  const over = used > plan.left;
  return (
    <Sheet title={evening ? 'Your evening' : 'The rest of today'} onClose={onClose} testId="day-plan">
      <p className="text-[17px] text-ink" aria-live="polite">
        <b>{spell(used)}</b> of tasks, <b>{spell(plan.left)}</b> {atMost !== null && plan.left === atMost ? 'left of a normal day for you' : `free before ${partTime('before_bed')}`}.
      </p>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-paper-2" role="img" aria-label={over ? 'More than fits' : 'Fits'}>
        <div className={`h-full rounded-full ${over ? 'bg-pen-red' : 'bg-ink'}`} style={{ width: `${Math.min(100, plan.left ? (used / plan.left) * 100 : 100)}%` }} />
      </div>
      {over && <p className={`${note} mt-1`}>Still more than fits. Move something below, or keep it if it has to be today.</p>}

      <h3 className="mt-5 text-[13px] font-semibold uppercase tracking-wide text-pencil">
        {evening ? 'Tonight' : 'Today'} · {staying.length}
      </h3>
      <ul data-testid="plan-keep">
        {staying.map((t) =>
          row(
            t,
            <button type="button" className={`${act} shrink-0 border border-rule text-ink-soft hover:border-ink`} aria-label={`${t.title}: can wait`} onClick={() => wait(t)}>
              Can wait
            </button>,
          ),
        )}
      </ul>
      {!staying.length && <p className={`${note} py-3`}>Nothing. {evening ? 'The evening’s yours.' : 'The rest of the day is yours.'}</p>}

      {waiting.length > 0 && (
        <>
          <h3 className="mt-5 text-[13px] font-semibold uppercase tracking-wide text-pencil">Can wait · {waiting.length}</h3>
          <ul data-testid="plan-wait">
            {waiting.map((t) =>
              row(
                t,
                <span className="flex shrink-0 items-center gap-1">
                  <select aria-label={`Move ${t.title} to`} className="min-h-11 rounded-md border border-rule bg-card px-2 text-[14px] text-ink" value={to.get(t.path)} onChange={(e) => move(t, e.target.value)}>
                    {days.map((d) => (
                      <option key={d} value={d}>
                        {dayName(d)}
                      </option>
                    ))}
                  </select>
                  <button type="button" className={`${act} border border-rule text-ink-soft hover:border-ink`} aria-label={`${t.title}: keep today`} onClick={() => move(t, null)}>
                    Keep
                  </button>
                </span>,
              ),
            )}
          </ul>
        </>
      )}
      <HabitsLeft />
      <div className="mt-6 flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => void accept()} data-testid="plan-accept">
          {waiting.length ? `Accept: move ${waiting.length}` : 'Looks good'}
        </button>
        <button type="button" className={ghost} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

// ---------- tasks you keep putting off ----------

export function PutOffCard({ now }: { now: Date }) {
  const { rt, tasks, logs, hasAi, openTask } = useApp();
  const { putOffAfter } = useSettings();
  const [hidden, hide] = useHiddenToday('putOffHidden');
  const [mode, setMode] = useState<null | 'smaller' | 'day'>(null);
  const [step, setStep] = useState('');
  const top = putOff(tasks, logs, putOffAfter, now)[0];
  useEffect(() => (setMode(null), setStep('')), [top?.task.id]);
  if (hidden !== false || !top) return null;
  const { task: t, times } = top;
  const svc = rt.service;
  const pick = async (day: string) => {
    await svc.update(t.path, { due_date: day }, { skipTodayCheck: true });
    await svc.decided(t.id, 'Picked a day for it');
  };
  const saturday = ymd(addDays(now, (6 - now.getDay() + 7) % 7 || 7));
  const monday = ymd(addDays(now, (8 - now.getDay()) % 7 || 7));
  return (
    <div className={card} data-testid="put-off-card">
      <p className="text-[15px] text-ink">
        You’ve put off{' '}
        <button type="button" className="font-bold underline decoration-rule underline-offset-2" onClick={() => openTask(t)}>
          {t.title}
        </button>{' '}
        {times} times. What would help?
      </p>
      {mode === 'smaller' ? (
        <form
          className="flex flex-wrap gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void svc.makeSmaller(t.path, step);
          }}
        >
          <input className={`${input} min-w-0 flex-1 basis-56`} autoFocus aria-label="First five minutes" placeholder="What’s the first five minutes of it?" value={step} onChange={(e) => setStep(e.target.value)} />
          <button type="submit" className={`${primary} disabled:opacity-40`} disabled={!step.trim()}>
            Start with that
          </button>
          {hasAi && (
            <button type="button" className={quiet} onClick={() => void svc.breakdown(t.path).then((r) => r && svc.decided(t.id, 'Broke it down'))}>
              Break it down for me
            </button>
          )}
          <button type="button" className={quiet} onClick={() => setMode(null)}>
            Back
          </button>
        </form>
      ) : mode === 'day' ? (
        <div className="flex flex-wrap items-center gap-1">
          {([['Today', ymd(now)], ['Tomorrow', ymd(addDays(now, 1))], ['Saturday', saturday], ['Monday', monday]] as const).map(([label, d]) => (
            <button key={label} type="button" className={quiet} onClick={() => void pick(d)}>
              {label}
            </button>
          ))}
          <input type="date" aria-label="Another day" className={`${input} w-auto`} min={ymd(now)} onChange={(e) => e.target.value && void pick(e.target.value)} />
          <button type="button" className={quiet} onClick={() => setMode(null)}>
            Back
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          <button type="button" className={primary} onClick={() => setMode('smaller')}>
            Make it smaller
          </button>
          <button type="button" className={quiet} onClick={() => setMode('day')}>
            Pick a day
          </button>
          <button type="button" className={quiet} onClick={() => void svc.decided(t.id, 'Moved to Someday').then(() => svc.toSomeday(t.path))}>
            Someday
          </button>
          <button type="button" className={`${quiet} text-pen-red`} onClick={() => void svc.remove(t.path)}>
            Drop it
          </button>
          <button type="button" className={quiet} onClick={() => void svc.decided(t.id, 'Decided to keep it as it is')}>
            Keep it
          </button>
          <button type="button" className={`${act} text-pencil hover:bg-paper-2`} onClick={hide}>
            Not now
          </button>
        </div>
      )}
    </div>
  );
}
