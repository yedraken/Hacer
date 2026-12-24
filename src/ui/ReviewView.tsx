// Review (§8.1): this week at a glance, a guided weekly review, Someday picks (A18), the activity feed
// and Recently deleted (§7.1).
import { useEffect, useMemo, useState } from 'react';
import { addDays, areaOf, isDeferred, addWeeks, currentWeek, describeEvent, decayStage, goalSummary, goalsFromFiles, loggedThisWeek, lastTouched, todayStr, tomorrowStr, weekStats, type Task } from '../core';
import { localDb } from '../storage/db';
import { incubatorFromFiles, tasksFromFiles } from '../app/taskService';
import { useApp } from './ctx';
import { Empty, SectionTitle, Sheet, btn, chip, ghost, input, note } from './kit';
import { TaskList } from './TaskList';
import { HabitsOverview } from './Habits';
import { LogForm } from './Goals';
import { Insights } from './Insights';

export function ReviewView() {
  const { files, tasks, logs, locked, openTask } = useApp();
  const today = todayStr();
  const all = useMemo(() => tasksFromFiles(files, (path) =>
    path.toLowerCase().endsWith('.md') && ['inbox', 'project', 'legacy', 'archive'].includes(areaOf(path)),
  ), [files]);
  const [stats, previous] = useMemo(() => {
    const now = new Date(`${today}T00:00:00`);
    return [weekStats(all, logs, now), weekStats(all, logs, addDays(now, -7))];
  }, [all, logs, today]);
  const delta = stats.done - previous.done;
  const active = stats.days.filter((day) => day.done > 0).length;
  const quick = stats.days.reduce((sum, day) => sum + day.quick, 0);
  const next = tasks.find((t) => t.status !== 'done' && t.estimated_minutes <= 5 &&
    !isDeferred(t) && !locked.has(t.path) && !t.tags.includes('waiting') && (!t.due_date || t.due_date <= today) &&
    (!t.due_week || t.due_week <= currentWeek()));
  const [guided, setGuided] = useState(false);
  const [bin, setBin] = useState(false);
  const max = Math.max(1, ...stats.days.map((d) => d.done));
  return (
    <div data-testid="review">
      <SectionTitle>Last 7 days</SectionTitle>
      <section className="rounded-xl border border-rule bg-card p-4">
        <h2 className="text-xl font-semibold">
          {stats.done ? `${stats.done} ${stats.done === 1 ? 'task' : 'tasks'} finished across ${active} ${active === 1 ? 'day' : 'days'}` : 'Start with one small win'}
        </h2>
        <p className="mt-1 text-sm text-pencil">
          {delta === 0 ? (stats.done ? 'You matched the previous 7 days.' : 'Your first finish will show up here.')
            : `${Math.abs(delta)} ${delta > 0 ? 'more' : 'fewer'} than the previous 7 days (${previous.done}).`}
        </p>
        <div className="mt-4 flex gap-2" role="img" aria-label={stats.days.map((d) => `${d.date}: ${d.done} finished`).join(', ')}>
          {stats.days.map((d) => (
            <div key={d.date} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-xs tabular-nums">
              <span>{d.done}</span>
              <div className="flex h-20 w-full max-w-10 items-end overflow-hidden rounded-md bg-paper-2">
                <div className="w-full rounded-t bg-ink/80" style={{ height: `${100 * d.done / max}%` }} />
              </div>
              <span className={d.date === today ? 'font-bold' : 'text-pencil'}>
                {new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}
              </span>
            </div>
          ))}
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-rule pt-3 text-center text-sm">
          <div><dt className="text-pencil">Quick wins</dt><dd className="font-semibold">{quick}</dd></div>
          <div><dt className="text-pencil">Estimated</dt><dd className="font-semibold">{Math.floor(stats.minutes / 60)}h {stats.minutes % 60}m</dd></div>
          <div><dt className="text-pencil">Day streak</dt><dd className="font-semibold">{stats.streak}</dd></div>
        </dl>
        {next && <button type="button" className="mt-4 w-full rounded-lg bg-paper-2 p-3 text-left text-sm" onClick={() => openTask(next)}>
          <span className="font-semibold">Quick win · {next.estimated_minutes}m</span>
          <span className="block truncate">{next.title}</span>
        </button>}
      </section>
      {stats.accuracy && <p className={`${note} mt-2`}>Your {stats.accuracy.estimate}-minute tasks take you about {stats.accuracy.actual} (from the Focus timer).</p>}
      <button type="button" className={`${btn} mt-4 w-full`} onClick={() => setGuided(true)} data-testid="start-review">
        Start weekly review · about 5 min
      </button>
      <Insights all={all} today={today} />
      <HabitsOverview />
      <Someday />
      <DidntHappen />
      <Activity />
      <button type="button" className={`${ghost} mt-4 w-full border border-rule`} onClick={() => setBin(true)} data-testid="open-bin">
        Recently deleted
      </button>
      {guided && <Guided onClose={() => setGuided(false)} />}
      {bin && <Bin onClose={() => setBin(false)} />}
    </div>
  );
}

function Someday() {
  const { rt, files } = useApp();
  const [picks, setPicks] = useState<string[]>([]);
  useEffect(() => void localDb.kv.get<string[]>('incubatorPicks').then((p) => setPicks(p ?? [])), [files]);
  const items = incubatorFromFiles(files).filter((t) => picks.includes(t.path));
  if (!items.length) return null;
  const drop = (p: string) => {
    const next = picks.filter((x) => x !== p);
    setPicks(next);
    void localDb.kv.set('incubatorPicks', next);
  };
  return (
    <div data-testid="resurrection">
      <SectionTitle>Someday · ready to become active?</SectionTitle>
      {items.map((t) => (
        <div key={t.path} className="flex min-h-14 items-center gap-1 border-b border-rule">
          <span className="min-w-0 flex-1 truncate text-[16px]">{t.title}</span>
          <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={() => void rt.service.activate(t.path).then(() => drop(t.path))}>
            Activate
          </button>
          <button type="button" className="min-h-11 px-2 text-[14px]" onClick={() => drop(t.path)}>
            Keep
          </button>
          <button type="button" className="min-h-11 px-2 text-[14px] text-pen-red" onClick={() => void rt.service.remove(t.path, true, 'Let go').then(() => drop(t.path))}>
            Let go
          </button>
        </div>
      ))}
    </div>
  );
}

function Activity() {
  const { tasks, logs, openTask } = useApp();
  const week = Date.now() - 7 * 86_400_000;
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const items = [...logs.entries()]
    .flatMap(([id, ev]) => ev.filter((e) => e.t >= week && e.type !== 'focus').map((e) => ({ id, e })))
    .sort((a, b) => b.e.t - a.e.t)
    .slice(0, 40);
  if (!items.length) return null;
  return (
    <div data-testid="activity">
      <SectionTitle>What changed this week</SectionTitle>
      <ul>
        {items.map(({ id, e }, i) => {
          const t = byId.get(id);
          return (
            <li key={i}>
              <button type="button" disabled={!t} className="flex min-h-12 w-full items-center gap-2 border-b border-rule text-left text-[14px]" onClick={() => t && openTask(t)}>
                <span className="w-14 shrink-0 text-pencil">{new Date(e.t).toLocaleDateString(undefined, { weekday: 'short' })}</span>
                <span className="min-w-0 flex-1 truncate text-ink">{t?.title ?? 'A deleted task'}</span>
                <span className="shrink-0 text-pencil">{describeEvent(e)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Guided({ onClose }: { onClose: () => void }) {
  const { rt, tasks, logs, metas, locked, files } = useApp();
  const goals = Object.entries(goalsFromFiles(files));
  const [step, setStep] = useState(0);
  const today = todayStr();
  const curW = currentWeek();
  const nextW = addWeeks(curW, 1);
  const open = tasks.filter((t) => t.status !== 'done');
  const inbox = open.filter((t) => t.project === 'Inbox' && !t.due_date && !t.due_week);
  const overdue = open.filter((t) => (t.due_date && t.due_date < today) || (!t.due_date && !!t.due_week && t.due_week < curW));
  const stale = open.filter((t) => decayStage(t, lastTouched(logs.get(t.id) ?? []), new Date(), { locked: locked.has(t.path) }) >= 21);
  const projects = [...new Set(open.map((t) => t.project))].filter((p) => p !== 'Inbox');
  const allDone = Object.keys(metas).filter((p) => metas[p].flow === 'sequential' && tasks.some((t) => t.project === p) && !open.some((t) => t.project === p));
  const nextWeek = open.filter((t) => (t.due_date && t.due_date > today && t.due_date <= new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)) || (!t.due_date && t.due_week === nextW));
  const waiting = open.filter((t) => t.tags.includes('waiting'));
  const steps: { title: string; body: React.ReactNode }[] = [
    { title: `Empty the Inbox (${inbox.length})`, body: inbox.length ? <TaskList tasks={inbox} listKey={null} /> : <Empty>Inbox is empty.</Empty> },
    {
      title: `Overdue (${overdue.length})`,
      body: overdue.length ? (
        <>
          <div className="mb-2 flex flex-wrap gap-1">
            <button type="button" className={chip(false)} onClick={() => overdue.forEach((t) => void rt.service.update(t.path, { due_date: tomorrowStr() }, { skipTodayCheck: true }))}>
              All to tomorrow
            </button>
            <button type="button" className={chip(false)} onClick={() => overdue.forEach((t) => void rt.service.update(t.path, { due_date: null, due_time: null, due_week: curW }, { skipTodayCheck: true }))}>
              All to this week
            </button>
            <button type="button" className={chip(false)} onClick={() => overdue.forEach((t) => void rt.service.update(t.path, { due_date: null, due_week: null }, { skipTodayCheck: true }))}>
              All to backlog
            </button>
          </div>
          <TaskList tasks={overdue} listKey={null} />
        </>
      ) : (
        <Empty>Nothing overdue.</Empty>
      ),
    },
    { title: `Still want these? (${stale.length})`, body: stale.length ? <TaskList tasks={stale} listKey={null} /> : <Empty>Nothing has gone stale.</Empty> },
    {
      title: 'Each project: is there a next step?',
      body: (
        <ul>
          {projects.map((p) => (
            <li key={p} className="flex min-h-12 items-center justify-between border-b border-rule text-[15px]">
              {p}
              <span className="text-pencil">{open.filter((t) => t.project === p).length} open</span>
            </li>
          ))}
          {allDone.map((p) => (
            <li key={p} className="flex min-h-12 items-center justify-between border-b border-rule text-[15px]">
              {p} · all steps done
              <button type="button" className="min-h-10 px-2 text-[14px] underline" onClick={() => void rt.service.archiveProject(p)}>
                Mark project complete
              </button>
            </li>
          ))}
          {!projects.length && !allDone.length && <Empty>No projects.</Empty>}
        </ul>
      ),
    },
    ...(goals.length
      ? [
          {
            title: 'Goals: anything to log?',
            body: (
              <ul data-testid="review-goals">
                {goals.map(([p, g]) => (
                  <li key={p} className="border-b border-rule py-3">
                    <p className="flex justify-between gap-3 text-[16px] text-ink">
                      <span className="min-w-0 truncate">{p}</span>
                      <span className="shrink-0 text-[13px] text-pencil">{goalSummary(g)}</span>
                    </p>
                    <p className="mb-2 text-[13px] text-pencil">{loggedThisWeek(g) ? `${loggedThisWeek(g)} logged in the last 7 days` : 'Nothing logged in the last 7 days'}</p>
                    <LogForm project={p} goal={g} />
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
    { title: `Waiting for: any replies? (${waiting.length})`, body: waiting.length ? <TaskList tasks={waiting} listKey={null} /> : <Empty>Nothing delegated.</Empty> },
    { title: 'Next week: what needs prep?', body: nextWeek.length ? <TaskList tasks={nextWeek as Task[]} listKey={null} /> : <Empty>A quiet week ahead.</Empty> },
  ];
  const cur = steps[step];
  return (
    <Sheet title={`Weekly review · ${step + 1} of ${steps.length}`} onClose={onClose} onBack={step ? () => setStep(step - 1) : undefined} testId="weekly-review">
      <h3 className="mb-2 text-[18px] font-semibold">{cur.title}</h3>
      {cur.body}
      <button type="button" className={`${btn} mt-4 w-full`} onClick={() => (step < steps.length - 1 ? setStep(step + 1) : onClose())}>
        {step < steps.length - 1 ? 'Next' : 'Finish'}
      </button>
    </Sheet>
  );
}

function Bin({ onClose }: { onClose: () => void }) {
  const { rt, files } = useApp();
  const [items, setItems] = useState<Awaited<ReturnType<typeof rt.service.binEntries>>>([]);
  const [q, setQ] = useState('');
  useEffect(() => void rt.service.binEntries().then(setItems), [rt, files]);
  const shown = items.filter((i) => i.title.toLowerCase().includes(q.toLowerCase()));
  const ago = (at: number) => {
    const d = Math.floor((Date.now() - at) / 86_400_000);
    return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
  };
  return (
    <Sheet title="Recently deleted" onClose={onClose} testId="bin">
      <input className={input} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the bin" />
      {shown.length ? (
        <ul className="mt-2">
          {shown.map((i) => (
            <li key={i.path} className="flex min-h-14 items-center gap-1 border-b border-rule">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[16px]">{i.title}</span>
                <span className="block text-[13px] text-pencil">deleted {ago(i.at)}</span>
              </span>
              <button type="button" className="min-h-11 px-2 text-[14px] font-medium" onClick={() => void rt.service.restore(i.path)}>
                Restore
              </button>
              <button type="button" className="min-h-11 px-2 text-[14px] text-pen-red" onClick={() => void rt.service.deleteForever([i.path])}>
                Delete forever
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>The bin is empty.</Empty>
      )}
      {items.length > 0 && (
        <button type="button" className={`${ghost} mt-3 text-pen-red`} onClick={() => confirm(`Delete ${items.length} item(s) forever? This can't be undone.`) && void rt.service.deleteForever(items.map((i) => i.path))}>
          Empty bin
        </button>
      )}
    </Sheet>
  );
}

function DidntHappen() {
  const { tasks } = useApp();
  const [open, setOpen] = useState(false);
  const failed = tasks.filter((t) => t.failed_execution && t.status !== 'done');
  if (!failed.length) return null;
  return (
    <div>
      <button type="button" className="mt-4 min-h-12 text-[15px] text-ink underline" onClick={() => setOpen(!open)}>
        Didn’t happen ({failed.length})
      </button>
      {open && <TaskList tasks={failed} listKey={null} />}
    </div>
  );
}
