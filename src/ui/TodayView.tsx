// Today (§5): filled for you within your focus limit. Fixed events first, then what's due, then
// suggestions (dashed until kept). Context muting, calendar whitespace (A12.1) and energy routing (A13)
// hide things only with a visible bar saying so.
import { TaskViews } from './TaskViews';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { externalBusy, readBusy } from '../app/calendarSync';
import { composeDigest } from '../app/digest';
import { showSnackbar } from '../app/events';
import { settings } from '../app/settings';
import { lengthOf, clockOf, contextKey, contextsInUse, dayAndWhen, fitsWindow, freeWindow, isMuted, isPlaceContext, matchSavedView, planToday, routeByEnergy, thisWeekTasks, todayStr, type CalendarBusy, type SavedView, type Task, type TodayList, type TodayPart, TODAY_LIST_LABELS } from '../core';
import { Cards, useCards } from './Cards';
import { EveningCard, LoadCard, PutOffCard } from './DayPlan';
import { useApp } from './ctx';
import { FocusTimer } from './FocusMode';
import { Target, ICON, Sun, X } from './icons';
import { Empty, SectionTitle, Sheet, chip, input } from './kit';
import { TaskList } from './TaskList';
import { useMediaQuery, useSettings } from './hooks';
import { dueLabel } from './TaskRow';
import { HabitRow } from './Habits';
import { DoneToday, HorizonBar, Round3Cards } from './round3';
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
  return s.contexts.find((c) => contextKey(c.name) === contextKey(s.activeContext!)) ?? { name: s.activeContext, mutedProjects: [], mutedTags: [] };
}

/** Hidden while a context is on: muted by its rules, or not in that @list. */
export const outOfContext = (t: Task, ctx: ReturnType<typeof activeContext>) => isMuted(t, ctx);

/** Chips: your contexts, then other @lists in use; tap to filter, + to add, Edit to remove any. */
export function ContextChips() {
  const { rt, tasks } = useApp();
  const s = useSettings();
  const ctx = activeContext();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const used = contextsInUse(tasks);
  const names = [...s.contexts.map((c) => c.name)];
  for (const u of used) if (!names.some((n) => contextKey(n) === u.name) && names.length < 12) names.push(u.name);
  const count = (n: string) => used.find((u) => u.name === contextKey(n))?.count ?? 0;
  const pick = (n: string) => void settings.update({ activeContext: ctx && contextKey(ctx.name) === contextKey(n) ? null : n, contextUntil: ctx && contextKey(ctx.name) === contextKey(n) ? null : Date.now() + 4 * 3_600_000 });

  const addContext = () => {
    const n = draft.trim().replace(/^@+/, '').replace(/\s+/g, ' ').slice(0, 40);
    if (!n || !contextKey(n)) return;
    if (!s.contexts.some((c) => contextKey(c.name) === contextKey(n))) {
      void settings.update({ contexts: [...s.contexts, { name: n, kind: 'list', mutedProjects: [], mutedTags: [] }] });
    }
    setDraft('');
    setAdding(false);
  };

  const removeContext = async (name: string) => {
    const cur = settings.get();
    const key = contextKey(name);
    const prev = { contexts: cur.contexts, activeContext: cur.activeContext, contextUntil: cur.contextUntil, wifiContexts: cur.wifiContexts };
    const nextContexts = cur.contexts.filter((c) => contextKey(c.name) !== key);
    const clearActive = cur.activeContext !== null && contextKey(cur.activeContext) === key;
    const nextWifi = Object.fromEntries(Object.entries(cur.wifiContexts).filter(([, v]) => contextKey(v) !== key));
    await settings.update({
      contexts: nextContexts,
      ...(clearActive ? { activeContext: null, contextUntil: null } : {}),
      wifiContexts: nextWifi,
    });
    const stripped = await rt.service.stripContextTag(name);
    showSnackbar({
      key: `rm-ctx-${key}`,
      message: stripped.count ? `Removed @${key} from ${stripped.count} task${stripped.count === 1 ? '' : 's'}` : `Removed @${key}`,
      action: {
        label: 'Undo',
        run: async () => {
          await settings.update(prev);
          for (const r of stripped.restore) await rt.service.writeRaw(r.path, r.content);
        },
      },
    });
  };

  return (
    <div className="mb-2 flex flex-col gap-1.5" data-testid="context-chips">
      <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Filter by context">
        {names.map((n) => {
          const active = !!ctx && contextKey(ctx.name) === contextKey(n);
          return editing ? (
            <span key={n} className="inline-flex min-h-10 items-center overflow-hidden rounded-full border border-rule bg-card pl-3 pr-1 text-[14px] text-ink">
              <span>@{n}</span>
              {count(n) > 0 && <span className="ml-1 text-[12px] text-pencil">{count(n)}</span>}
              <button
                type="button"
                aria-label={`Remove @${n}`}
                className="ml-1 grid size-9 place-items-center rounded-full text-pen-red hover:bg-paper-2"
                onClick={() => void removeContext(n)}
              >
                <X {...ICON} size={15} />
              </button>
            </span>
          ) : (
            <button key={n} type="button" aria-pressed={active} className={chip(active)} onClick={() => pick(n)} title={isPlaceContext(n) ? `@${contextKey(n)} tasks, plus tasks you can do anywhere` : `Only @${contextKey(n)} tasks`}>
              @{n}
              {count(n) > 0 && <span className="ml-1 text-[12px] opacity-70">{count(n)}</span>}
            </button>
          );
        })}
        {!adding && !editing && (
          <button
            type="button"
            aria-label="Add a context"
            className="min-h-10 rounded-full px-3 text-[14px] text-pencil hover:bg-paper-2"
            onClick={() => setAdding(true)}
          >
            +
          </button>
        )}
        {names.length > 0 && !adding && (
          <button
            type="button"
            aria-label={editing ? 'Done editing contexts' : 'Edit contexts'}
            className="min-h-10 rounded-full px-2.5 text-[13px] text-pencil hover:bg-paper-2 hover:text-ink"
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? 'Done' : 'Edit'}
          </button>
        )}
      </div>
      {adding && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            addContext();
          }}
        >
          <input
            className={`${input} min-h-10 w-44 flex-1 text-[15px] sm:flex-none`}
            aria-label="New context name"
            placeholder="e.g. Shopping, Calls"
            enterKeyHint="done"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoFocus
          />
          <button type="submit" className="min-h-10 rounded-lg bg-ink px-3 text-[14px] font-medium text-paper disabled:opacity-40" disabled={!draft.trim()}>
            Add
          </button>
          <button type="button" className="min-h-10 rounded-lg px-2.5 text-[14px] text-pencil hover:bg-paper-2" onClick={() => (setAdding(false), setDraft(''))}>
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}

export function TodayView() {
  const { rt, s, tasks, locked, logs } = useApp();
  const busy = useBusy();
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [showMuted, setShowMuted] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const [selectToday, setSelectToday] = useState(false);
  const [selectWeek, setSelectWeek] = useState(false);
  const [activeView, setActiveView] = useState<SavedView | null>(null);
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
  const off = (x: TodayPart) => s.layout.hiddenToday.includes(x);
  const pool = off('suggestions') ? plan.due : [...plan.due, ...plan.suggested];
  const looseShown = showMuted ? plan.loose : plan.loose.filter((t) => !outOfContext(t, ctx));
  const weekAll = useMemo(() => thisWeekTasks(tasks, now, locked), [tasks, now, locked]);
  const muted = [...pool, ...plan.loose, ...weekAll].filter((t) => outOfContext(t, ctx));
  const afterMute = showMuted ? pool : pool.filter((t) => !muted.includes(t));
  const weekList = showMuted ? weekAll : weekAll.filter((t) => !muted.includes(t));
  const fits = afterMute.filter((t) => fitsWindow(t, win?.minutes ?? null));
  const { shown, saved } = routeByEnergy(fits, now, s.energyHours);
  const list = showSaved ? [...shown, ...saved] : shown;
  const suggestions = new Set(now.getHours() < 11 ? plan.suggested.map((t) => t.path) : []);
  const digest = now.getHours() < 12 && !off('briefing') ? composeDigest('morning', tasks, logs, busy, now, locked) : null;
  const top = shown.find((t) => t.estimated_minutes <= 5) ?? shown[0];
  const xl = useMediaQuery('(min-width: 1280px)') && !off('side');
  const evening = useCards().some((c) => c.kind === 'evening' && c.date === todayStr(now));
  const [peek, setPeek] = useState<TodayList[]>([]);
  const desk = useMediaQuery('(min-width: 900px)');
  const pinnedViews = useMemo(() => (s.savedViews ?? []).filter((v) => v.pinned !== false), [s.savedViews]);
  const activeViewTasks = useMemo(() => (activeView ? matchSavedView(tasks, activeView, now) : []), [activeView, tasks, now]);
  const soon = tasks
    .filter((t) => t.status !== 'done' && t.due_date && t.due_date > todayStr(now))
    .sort((a, b) => (a.due_date! + (clockOf(a) ?? '') < b.due_date! + (clockOf(b) ?? '') ? -1 : 1))
    .slice(0, 6);
  const total = list.reduce((sum, t) => sum + lengthOf(t), 0);

  // Each list in the order you chose. A hidden one with tasks in it leaves a line, so nothing goes missing.
  const quiet = (id: TodayList, n: number) =>
    off(id as TodayPart) && !peek.includes(id) ? (
      n > 0 && (
        <button type="button" className="mt-2 min-h-11 w-full rounded-md text-left text-[14px] text-pencil hover:bg-paper-2" onClick={() => setPeek([...peek, id])} data-testid={`hidden-${id}`}>
          ▸ {TODAY_LIST_LABELS[id]} ({n})
        </button>
      )
    ) : null;
  const lists: Record<TodayList, React.ReactNode> = {
    fixed: quiet('fixed', xl ? 0 : plan.fixed.length) ?? (plan.fixed.length > 0 && !xl && (
          <>
            <SectionTitle>Fixed</SectionTitle>
            <TaskList tasks={plan.fixed} listKey={null} testId="today-fixed" />
          </>
        )),
    loose: quiet('loose', looseShown.length) ?? (looseShown.length > 0 && (
          <>
            <SectionTitle>Through the day</SectionTitle>
            <TaskList tasks={looseShown} listKey={null} testId="today-loose" />
          </>
        )),
    list: (
      <>
        <SectionTitle
          right={
            <span className="flex items-center gap-1.5">
              {list.length > 0 && (
                <button
                  type="button"
                  data-testid="today-select-toggle"
                  className="min-h-10 rounded-full px-2.5 text-[13px] font-medium text-pencil hover:bg-paper-2 hover:text-ink"
                  onClick={() => setSelectToday((v) => !v)}
                >
                  {selectToday ? 'Done' : 'Select'}
                </button>
              )}
              {top && !selectToday && (
                <button type="button" className="flex min-h-10 items-center gap-1 rounded-full bg-ink px-3 text-[14px] font-medium text-paper" onClick={() => setFocus(top)} data-testid="focus-start">
                  <Target {...ICON} size={16} /> Focus
                </button>
              )}
            </span>
          }
        >
          Today · {list.length}/{s.focusLimit} · {Math.round(total / 6) / 10} h
        </SectionTitle>
        {list.length ? (
          <TaskList
            tasks={list}
            listKey={s.keepMyOrder ? 'today' : `today-${todayStr()}`}
            testId="today-list"
            selectMode={selectToday}
            onSelectModeChange={setSelectToday}
            suggestions={suggestions}
            onKeep={(t) => void rt.service.addToToday(t.path)}
            onSkip={(t) => void rt.service.skipToday(t.path).then(() => rt.service.skippedToday().then(setSkipped))}
          />
        ) : looseShown.length ? null : (
          <Empty action={{ label: 'Add a task', onClick: () => window.dispatchEvent(new CustomEvent('new-task')) }}>Nothing planned for today. Add something, or pull one in from the Inbox.</Empty>
        )}
      </>
    ),
    week: quiet('week', weekList.length) ?? (weekList.length > 0 && (
          <section data-testid="this-week-section">
            <SectionTitle
              right={
                <button
                  type="button"
                  data-testid="week-select-toggle"
                  className="min-h-10 rounded-full px-2.5 text-[13px] font-medium text-pencil hover:bg-paper-2 hover:text-ink"
                  onClick={() => setSelectWeek((v) => !v)}
                >
                  {selectWeek ? 'Done' : 'Select'}
                </button>
              }
            >
              This week · {weekList.length}
            </SectionTitle>
            <TaskList tasks={weekList} listKey="this-week" testId="this-week-list" selectMode={selectWeek} onSelectModeChange={setSelectWeek} />
          </section>
        )),
  };

  return (
    <div data-testid="today">
      {!off('countdowns') && <HorizonBar />}
      {!off('contexts') && <ContextChips />}
      {pinnedViews.length > 0 && !off('views') && (
        <div className="mb-2 flex flex-wrap items-center gap-1" data-testid="saved-views-bar" role="toolbar" aria-label="Saved views">
          {pinnedViews.map((v) => {
            const cnt = matchSavedView(tasks, v, now).length;
            return (
              <button key={v.id} type="button" className={chip(activeView?.id === v.id)} onClick={() => setActiveView(v)}>
                ★ {v.name} <span className="ml-1 text-[12px] opacity-70">{cnt}</span>
              </button>
            );
          })}
        </div>
      )}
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
      {desk && !off('habits') && <HabitRow />}
      <Round3Cards />
      {evening ? <EveningCard now={now} busy={busy} /> : !off('load') && <LoadCard now={now} busy={busy} />}
      {!off('stuck') && <PutOffCard now={now} />}
      <Cards />
      <TaskViews scope="today" plain={off('modes')} tasks={[...new Set([...plan.fixed, ...looseShown, ...list, ...weekList])]}>
        {s.layout.todayOrder.map((id) => <Fragment key={id}>{lists[id]}</Fragment>)}
      </TaskViews>
      <DoneTail belongs={(t) => (!!t.due_date && t.due_date <= todayStr(now)) || t.completed_at?.slice(0, 10) === todayStr(now)} />
      {!off('done') && <DoneToday />}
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
                    <span className="w-20 shrink-0 text-pencil">{dayAndWhen(dueLabel(t.due_date)?.text ?? '', t)}</span>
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
      {activeView && (
        <Sheet
          title={`${activeView.name} · ${activeViewTasks.length}`}
          onClose={() => setActiveView(null)}
          testId="saved-view-sheet"
          actions={
            <button
              type="button"
              className="min-h-11 px-2 text-[13px] text-pen-red hover:underline"
              onClick={async () => {
                const prev = s.savedViews ?? [];
                const removed = activeView;
                setActiveView(null);
                await settings.update({ savedViews: prev.filter((v) => v.id !== removed.id) });
                showSnackbar({
                  key: `rm-sv-${removed.id}`,
                  message: `Removed Smart View “${removed.name}”`,
                  action: { label: 'Undo', run: () => void settings.update({ savedViews: prev }) },
                });
              }}
            >
              Remove
            </button>
          }
        >
          <p className="mb-2 text-[13px] text-pencil">
            Filter: <code className="rounded bg-paper-2 px-1.5 py-0.5 text-ink">{[activeView.tag ? (activeView.tag.startsWith('@') ? activeView.tag : `#${activeView.tag}`) : '', activeView.query].filter(Boolean).join(' ')}</code>
          </p>
          {activeViewTasks.length ? <TaskList tasks={activeViewTasks} listKey={null} testId="saved-view-list" /> : <Empty>No open tasks match this view right now.</Empty>}
        </Sheet>
      )}
      <p className="sr-only">{todayStr()}</p>
    </div>
  );
}
