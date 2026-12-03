// Today (§5): filled for you within your focus limit. Fixed events first, then what's due, then
// suggestions (dashed until kept). Context muting, calendar whitespace (A12.1) and energy routing (A13)
// hide things only with a visible bar saying so.
import { useEffect, useMemo, useState } from 'react';
import { externalBusy, readBusy } from '../app/calendarSync';
import { composeDigest } from '../app/digest';
import { settings } from '../app/settings';
import { fitsWindow, freeWindow, isMuted, planToday, routeByEnergy, todayStr, type CalendarBusy, type Task } from '../core';
import { Cards } from './Cards';
import { useApp } from './ctx';
import { FocusTimer } from './FocusMode';
import { Target, ICON, Sun } from './icons';
import { Empty, SectionTitle, chip } from './kit';
import { TaskList } from './TaskList';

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
  return s.contexts.find((c) => c.name === s.activeContext) ?? null;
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
  const muted = pool.filter((t) => isMuted(t, ctx));
  const afterMute = showMuted ? pool : pool.filter((t) => !muted.includes(t));
  const fits = afterMute.filter((t) => fitsWindow(t, win?.minutes ?? null));
  const { shown, saved } = routeByEnergy(fits, now, s.energyHours);
  const list = showSaved ? [...shown, ...saved] : shown;
  const suggestions = new Set(now.getHours() < 11 ? plan.suggested.map((t) => t.path) : []);
  const digest = now.getHours() < 12 ? composeDigest('morning', tasks, logs, busy, now, locked) : null;
  const top = shown.find((t) => t.estimated_minutes <= 5) ?? shown[0];
  const total = list.reduce((sum, t) => sum + t.estimated_minutes, 0);

  return (
    <div data-testid="today">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {s.contexts.map((c) => (
          <button key={c.name} type="button" className={chip(ctx?.name === c.name)} onClick={() => void settings.update({ activeContext: ctx?.name === c.name ? null : c.name, contextUntil: ctx?.name === c.name ? null : Date.now() + 4 * 3_600_000 })}>
            {c.name}
          </button>
        ))}
      </div>
      {ctx && muted.length > 0 && (
        <p className="mb-2 flex min-h-10 items-center justify-between rounded-md bg-paper-2 px-3 text-[14px] text-ink-soft" data-testid="muting-bar">
          {ctx.name} · {muted.length} task{muted.length === 1 ? '' : 's'} hidden
          <button type="button" className="min-h-10 px-2 font-medium text-ink underline" onClick={() => setShowMuted(!showMuted)}>
            {showMuted ? 'Hide' : 'Show'}
          </button>
        </p>
      )}
      {win && win.minutes <= 60 && (
        <p className="mb-2 rounded-md bg-paper-2 px-3 py-2 text-[14px] text-ink-soft" data-testid="whitespace-bar">
          {win.minutes === 0 ? `In ${win.next.title ?? 'a meeting'} now` : `${win.minutes} min until ${win.next.title ?? 'your next event'}`} · showing tasks that fit
        </p>
      )}
      {digest && (
        <button type="button" className="mb-2 flex w-full items-start gap-3 rounded-lg border border-rule bg-card p-3 text-left" onClick={() => window.dispatchEvent(new CustomEvent('open-focus'))} data-testid="digest-card">
          <Sun {...ICON} className="mt-0.5 shrink-0 text-ink" />
          <span>
            <span className="block text-[15px] font-semibold text-ink">{digest.title}</span>
            <span className="block text-[14px] text-ink-soft">{digest.body}</span>
            <span className="mt-1 block text-[13px] font-medium text-ink underline">Open your briefing</span>
          </span>
        </button>
      )}
      <Cards />
      {plan.fixed.length > 0 && (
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
        <Empty>Nothing planned. Add something below, or pull one from the Inbox.</Empty>
      )}
      {saved.length > 0 && (
        <button type="button" className="mt-2 min-h-12 w-full rounded-md text-left text-[14px] text-ink-soft hover:bg-paper-2" onClick={() => setShowSaved(!showSaved)} data-testid="saved-for-morning">
          {showSaved ? '▾' : '▸'} Saved for tomorrow morning ({saved.length})
        </button>
      )}
      {focus && <FocusTimer task={focus} onClose={() => setFocus(null)} />}
      <p className="sr-only">{todayStr()}</p>
    </div>
  );
}
