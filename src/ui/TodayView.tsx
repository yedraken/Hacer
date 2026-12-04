// Today (§5): filled for you within your focus limit. Fixed events first, then what's due, then
// suggestions (dashed until kept). Context muting, calendar whitespace (A12.1) and energy routing (A13)
// hide things only with a visible bar saying so.
import { useEffect, useMemo, useState } from 'react';
import { externalBusy, readBusy } from '../app/calendarSync';
import { composeDigest } from '../app/digest';
import { settings } from '../app/settings';
import { contextKey, contextsInUse, fitsWindow, freeWindow, isMuted, isPlaceContext, planToday, routeByEnergy, todayStr, type CalendarBusy, type Task } from '../core';
import { Cards } from './Cards';
import { useApp } from './ctx';
import { FocusTimer } from './FocusMode';
import { Target, ICON, Sun } from './icons';
import { Empty, SectionTitle, chip } from './kit';
import { TaskList } from './TaskList';
import { useMediaQuery, useSettings } from './hooks';
import { dueLabel } from './TaskRow';
import { DoneToday, HabitRow, HorizonBar, Round3Cards } from './round3';
import { DoneTail } from './DoneTail';

export function useBusy(day = new Date()): CalendarBusy[] {
  const { tasks } = useApp();
  const [busy, setBusy] = useState<CalendarBusy[]>([]);
  const key = todayStr(day);
  useEffect(() => {
    let live = true;
    const load = () => void readBusy(new Date(day.getFullYear(), day.getMonth(), day.getDate()), new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59)).then((b) => live && setBusy(b));
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useMemo(() => externalBusy(busy, tasks), [busy, tasks]);
}

export function activeContext() {
  const s = settings.get();
  if (!s.activeContext || (s.contextUntil && s.contextUntil < Date.now())) return null;
  // A context from Settings, or any @list in use (e.g. @kate).
  return s.contexts.find((c) => c.name.toLowerCase() === s.activeContext!.toLowerCase()) ?? { name: s.activeContext, mutedProjects: [], mutedTags: [] };
}

/** Hidden while a context is on: muted by its rules, or not in that @list. */
export const outOfContext = (t: Task, ctx: ReturnType<typeof activeContext>) => isMuted(t, ctx);

/** Chips: your contexts, then other @lists in use; tap to filter, + to add. */
export function ContextChips() {
  const { tasks } = useApp();
  const s = useSettings();
  const ctx = activeContext();
  const used = contextsInUse(tasks);
  const names = [...s.contexts.map((c) => c.name)];
  for (const u of used) if (!names.some((n) => contextKey(n) === u.name) && names.length < 10) names.push(u.name);
  const count = (n: string) => used.find((u) => u.name === contextKey(n))?.count ?? 0;
  const pick = (n: string) => void settings.update({ activeContext: ctx && contextKey(ctx.name) === contextKey(n) ? null : n, contextUntil: ctx && contextKey(ctx.name) === contextKey(n) ? null : Date.now() + 4 * 3_600_000 });
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1" data-testid="context-chips" role="toolbar" aria-label="Filter by context">
      {names.map((n) => (
        <button key={n} type="button" aria-pressed={!!ctx && contextKey(ctx.name) === contextKey(n)} className={chip(!!ctx && contextKey(ctx.name) === contextKey(n))} onClick={() => pick(n)} title={isPlaceContext(n) ? `@${contextKey(n)} tasks, plus tasks you can do anywhere` : `Only @${contextKey(n)} tasks`}>
          @{n}
          {count(n) > 0 && <span className="ml-1 text-[12px] opacity-70">{count(n)}</span>}
        </button>
      ))}
      <button
        type="button"
        aria-label="Add a context"
        className="min-h-10 rounded-full px-3 text-[14px] text-pencil hover:bg-paper-2"
        onClick={() => {
          const n = prompt('New context (a place or a list), e.g. Garden, Errands, Calls')?.trim().replace(/^@/, '');
          if (n && !s.contexts.some((c) => contextKey(c.name) === contextKey(n))) void settings.update({ contexts: [...s.contexts, { name: n, mutedProjects: [], mutedTags: [] }] });
        }}
      >
        +
      </button>
    </div>
  );
}

export function TodayView() {
  const { rt, s, tasks, locked, logs } = useApp();
  const busy = useBusy();
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [showMuted, setShowMuted] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const [focus, setFocus] = useState<Task | null>(null);
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => void rt.service.skippedToday().then(setSkipped), [rt, tasks]);

  const plan = useMemo(() => planToday({ tasks, locked, limit: s.focusLimit, now, busy, skipped }), [tasks, locked, s.focusLimit, now, busy, skipped]);
  const ctx = activeContext();
  const win = freeWindow(busy, now);
  const pool = [...plan.due, ...plan.suggested];
  const muted = pool.filter((t) => outOfContext(t, ctx));
  const afterMute = showMuted ? pool : pool.filter((t) => !muted.includes(t));
  const fits = afterMute.filter((t) => fitsWindow(t, win?.minutes ?? null));
  const { shown, saved } = routeByEnergy(fits, now, s.energyHours);
  const list = showSaved ? [...shown, ...saved] : shown;
  const suggestions = new Set(now.getHours() < 11 ? plan.suggested.map((t) => t.path) : []);
  const digest = now.getHours() < 12 ? composeDigest('morning', tasks, logs, busy, now, locked) : null;
  const top = shown.find((t) => t.estimated_minutes <= 5) ?? shown[0];
  const xl = useMediaQuery('(min-width: 1280px)');
  const desk = useMediaQuery('(min-width: 900px)');
  const soon = tasks
    .filter((t) => t.status !== 'done' && t.due_date && t.due_date > todayStr(now))
    .sort((a, b) => (a.due_date! + (a.due_time ?? '') < b.due_date! + (b.due_time ?? '') ? -1 : 1))
    .slice(0, 6);
  const total = list.reduce((sum, t) => sum + t.estimated_minutes, 0);

  return (
    <div data-testid="today">
      <HorizonBar />
      <ContextChips />
      {ctx && muted.length > 0 && (
        <p className="mb-2 flex min-h-10 items-center justify-between rounded-md bg-paper-2 px-3 text-[14px] text-ink-soft" data-testid="muting-bar">
          @{ctx.name} · {muted.length} task{muted.length === 1 ? '' : 's'} hidden
          <span className="flex gap-1">
            <button type="button" className="min-h-10 px-2 font-medium text-ink underline" onClick={() => window.dispatchEvent(new CustomEvent('open-find', { detail: `@${contextKey(ctx.name)}` }))}>
              All @{contextKey(ctx.name)}
              {contextsInUse(tasks).find((u) => u.name === contextKey(ctx.name))?.count ? ` (${contextsInUse(tasks).find((u) => u.name === contextKey(ctx.name))!.count})` : ''}
            </button>
            <button type="button" className="min-h-10 px-2 font-medium text-ink underline" onClick={() => setShowMuted(!showMuted)}>
              {showMuted ? 'Hide' : 'Show'}
            </button>
          </span>
        </p>
      )}
      {win && win.minutes <= 60 && (
        <p className="mb-2 rounded-md bg-paper-2 px-3 py-2 text-[14px] text-ink-soft" data-testid="whitespace-bar">
          {win.minutes === 0 ? `In ${win.next.title ?? 'a meeting'} now` : `${win.minutes} min until ${win.next.title ?? 'your next event'}`} · showing tasks that fit
        </p>
      )}
      {digest && !xl && (
        <button type="button" className="mb-2 flex w-full items-start gap-3 rounded-lg border border-rule bg-card p-3 text-left" onClick={() => window.dispatchEvent(new CustomEvent('open-focus'))} data-testid="digest-card">
          <Sun {...ICON} className="mt-0.5 shrink-0 text-ink" />
          <span>
            <span className="block text-[15px] font-semibold text-ink">{digest.title}</span>
            <span className="block text-[14px] text-ink-soft">{digest.body}</span>
            <span className="mt-1 block text-[13px] font-medium text-ink underline">Open your briefing</span>
          </span>
        </button>
      )}
      <div className={xl ? 'grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-10' : ''}>
      <div className="min-w-0">
      {desk && <HabitRow />}
      <Round3Cards />
      <Cards />
      {plan.fixed.length > 0 && !xl && (
        <>
          <SectionTitle>Fixed</SectionTitle>
          <TaskList tasks={plan.fixed} listKey={null} testId="today-fixed" />
        </>
      )}
      <SectionTitle
        right={
          top && (
            <button type="button" className="flex min-h-10 items-center gap-1 rounded-full bg-ink px-3 text-[14px] font-medium text-paper" onClick={() => setFocus(top)} data-testid="focus-start">
              <Target {...ICON} size={16} /> Focus
            </button>
          )
        }
      >
        Today · {list.length}/{s.focusLimit} · {Math.round(total / 6) / 10} h
      </SectionTitle>
      {list.length ? (
        <TaskList
          tasks={list}
          listKey={s.keepMyOrder ? 'today' : `today-${todayStr()}`}
          testId="today-list"
          suggestions={suggestions}
          onKeep={(t) => void rt.service.addToToday(t.path)}
          onSkip={(t) => void rt.service.skipToday(t.path).then(() => rt.service.skippedToday().then(setSkipped))}
        />
      ) : (
        <Empty action={{ label: 'Add a task', onClick: () => window.dispatchEvent(new CustomEvent('new-task')) }}>Nothing planned for today. Add something, or pull one in from the Inbox.</Empty>
      )}
      <DoneTail belongs={(t) => (!!t.due_date && t.due_date <= todayStr(now)) || t.completed_at?.slice(0, 10) === todayStr(now)} />
      <DoneToday />
      {saved.length > 0 && (
        <button type="button" className="mt-2 min-h-12 w-full rounded-md text-left text-[14px] text-ink-soft hover:bg-paper-2" onClick={() => setShowSaved(!showSaved)} data-testid="saved-for-morning">
          {showSaved ? '▾' : '▸'} Saved for tomorrow morning ({saved.length})
        </button>
      )}
      </div>
      {xl && (
        <aside className="sticky top-24 flex flex-col gap-4">
          {digest && (
            <button type="button" className="flex items-start gap-3 rounded-xl border border-rule bg-card p-4 text-left shadow-sm" onClick={() => window.dispatchEvent(new CustomEvent('open-focus'))} data-testid="digest-card">
              <Sun {...ICON} className="mt-0.5 shrink-0 text-ink" />
              <span>
                <span className="block text-[15px] font-semibold text-ink">{digest.title}</span>
                <span className="block text-[14px] text-ink-soft">{digest.body}</span>
                <span className="mt-1 block text-[13px] font-medium text-ink underline">Open your briefing</span>
              </span>
            </button>
          )}
          <div className="rounded-xl border border-rule bg-card p-4 shadow-sm">
            <p className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-pencil">Schedule today</p>
            {plan.fixed.length || busy.length ? (
              <ul className="flex flex-col gap-1.5">
                {[...plan.fixed.map((t) => ({ time: t.due_time!, title: t.title, mine: true })), ...busy.map((b) => ({ time: `${String(b.start.getHours()).padStart(2, '0')}:${String(b.start.getMinutes()).padStart(2, '0')}`, title: b.title ?? 'Busy', mine: false }))]
                  .sort((a, b) => (a.time < b.time ? -1 : 1))
                  .map((e, i) => (
                    <li key={i} className={`flex gap-3 text-[14px] ${e.mine ? 'text-ink' : 'text-pencil'}`}>
                      <span className="w-11 shrink-0 tabular-nums">{e.time}</span>
                      <span className="truncate">{e.title}</span>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="text-[14px] text-pencil">No meetings. A good day for deep work.</p>
            )}
          </div>
          {soon.length > 0 && (
            <div className="rounded-xl border border-rule bg-card p-4 shadow-sm">
              <p className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-pencil">Coming up</p>
              <ul className="flex flex-col gap-1.5">
                {soon.map((t) => (
                  <li key={t.path} className="flex gap-3 text-[14px] text-ink">
                    <span className="w-20 shrink-0 text-pencil">{dueLabel(t.due_date)?.text}{t.due_time ? ` ${t.due_time}` : ''}</span>
                    <span className="truncate">{t.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      )}
      </div>
      {focus && <FocusTimer task={focus} onClose={() => setFocus(null)} />}
      <p className="sr-only">{todayStr()}</p>
    </div>
  );
}
