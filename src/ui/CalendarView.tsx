// Calendar (§4.3): Day · Week · Month · Agenda in one component. Timed tasks are blocks sized by their
// minutes; drag a block (press and hold on touch) to move it; your real calendar's events show in grey.
import { useEffect, useMemo, useRef, useState } from 'react';
import { externalBusy, pullCalendarChanges, readBusy } from '../app/calendarSync';
import { showSnackbar } from '../app/events';
import { addDays, at, hhmm, isoWeek, weekLabel, ymd, type CalendarBusy, type Task } from '../core';
import { useApp } from './ctx';
import { CalendarDays, ChevronLeft, ChevronRight, ICON, RefreshCw } from './icons';
import { Empty, Segmented } from './kit';
import { useMediaQuery } from './hooks';

type Mode = 'day' | 'week' | 'month' | 'agenda';
const HOUR_PX = 48;
const START_H = 6;
const END_H = 23;

const startOfWeek = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));

function useRangeBusy(from: Date, to: Date): CalendarBusy[] {
  const { tasks } = useApp();
  const [busy, setBusy] = useState<CalendarBusy[]>([]);
  const key = `${ymd(from)}-${ymd(to)}`;
  useEffect(() => {
    let live = true;
    void readBusy(from, to).then((b) => live && setBusy(b));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useMemo(() => externalBusy(busy, tasks), [busy, tasks]);
}

export function CalendarView() {
  const { rt, tasks } = useApp();
  const wide = useMediaQuery('(min-width: 600px)');
  const [mode, setMode] = useState<Mode>('week');
  const [anchor, setAnchor] = useState(new Date());
  const [sevenOnPhone, setSeven] = useState(false);
  const [syncingCal, setSyncingCal] = useState(false);
  const dated = tasks.filter((t) => t.due_date);
  const weekly = tasks.filter((t) => !t.due_date && t.due_week && t.status !== 'done');
  const hasLinked = useMemo(() => tasks.some((t) => t.status !== 'done' && !!t.calendar_event), [tasks]);

  const syncFromCalendar = async () => {
    if (syncingCal) return;
    setSyncingCal(true);
    try {
      const r = await pullCalendarChanges(tasks, async (path, patch, note) => {
        await rt.service.update(path, patch, { skipTodayCheck: true, history: { type: 'calendar', note } });
      });
      const msg =
        r.updated || r.unlinked
          ? `Calendar synced: ${[r.updated ? `${r.updated} rescheduled` : '', r.unlinked ? `${r.unlinked} unlinked` : ''].filter(Boolean).join(', ')}`
          : r.checked
            ? 'Calendar is up to date'
            : 'No linked calendar events to sync';
      showSnackbar({ key: 'cal-pull', message: msg });
    } finally {
      setSyncingCal(false);
    }
  };

  const days = useMemo(() => {
    if (mode === 'day') return [anchor];
    if (mode === 'week') {
      if (!wide && !sevenOnPhone) return [0, 1, 2].map((i) => addDays(anchor, i));
      const s = startOfWeek(anchor);
      return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(s, i));
    }
    return [];
  }, [mode, anchor, wide, sevenOnPhone]);

  const step = mode === 'day' ? 1 : mode === 'week' ? days.length : mode === 'month' ? 30 : 14;
  const shift = (dir: number) => {
    if (mode === 'month') setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1));
    else setAnchor(addDays(anchor, dir * step));
  };
  const label =
    mode === 'month'
      ? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
      : mode === 'day'
        ? anchor.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
        : `${days[0]?.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) ?? ''} – ${days[days.length - 1]?.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) ?? ''}`;

  return (
    <div data-testid="calendar">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Calendar view"
          value={mode}
          onChange={setMode}
          options={[
            ['day', 'Day'],
            ['week', 'Week'],
            ['month', 'Month'],
            ['agenda', 'Agenda'],
          ]}
        />
        <span className="flex items-center gap-1">
          {hasLinked && (
            <button
              type="button"
              data-testid="calendar-pull-sync"
              disabled={syncingCal}
              className="flex min-h-10 items-center gap-1 rounded-full border border-rule bg-card px-2.5 text-[13px] text-ink hover:border-ink disabled:opacity-50"
              onClick={() => void syncFromCalendar()}
            >
              <RefreshCw {...ICON} size={14} className={syncingCal ? 'animate-spin' : ''} /> Sync
            </button>
          )}
          {mode === 'week' && !wide && (
            <button type="button" className="min-h-10 px-2 text-[13px] text-ink-soft underline" onClick={() => setSeven(!sevenOnPhone)}>
              {sevenOnPhone ? '3 days' : '7 days'}
            </button>
          )}
        </span>
      </div>
      <div className="mb-2 flex items-center gap-1">
        <button type="button" aria-label="Previous" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => shift(-1)}>
          <ChevronLeft {...ICON} />
        </button>
        <button type="button" className="min-h-10 rounded-full px-3 text-[14px] text-ink hover:bg-paper-2" onClick={() => setAnchor(new Date())}>
          Today
        </button>
        <button type="button" aria-label="Next" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => shift(1)}>
          <ChevronRight {...ICON} />
        </button>
        <span className="ml-1 truncate text-[15px] font-medium text-ink">{label}</span>
      </div>
      {mode === 'month' ? (
        <Month anchor={anchor} tasks={dated} onDay={(d) => (setAnchor(d), setMode('day'))} />
      ) : mode === 'agenda' ? (
        <Agenda from={anchor} tasks={dated} weekly={weekly} />
      ) : (
        <Grid days={days} tasks={dated} weekly={weekly} onSwipe={shift} />
      )}
    </div>
  );
}

function Grid({ days, tasks, weekly, onSwipe }: { days: Date[]; tasks: Task[]; weekly: Task[]; onSwipe: (dir: number) => void }) {
  const { rt, openTask } = useApp();
  const busy = useRangeBusy(days[0], addDays(days[days.length - 1], 1));
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ path: string; dy: number; dcol: number } | null>(null);
  const [placing, setPlacing] = useState<Task | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const press = useRef<{ x: number; y: number; t: number; path: string | null; timer: ReturnType<typeof setTimeout> | null; armed: boolean } | null>(null);
  const now = new Date();
  const visibleWeeks = useMemo(() => new Set(days.map((d) => isoWeek(d))), [days]);
  const weekFlex = useMemo(() => weekly.filter((t) => t.due_week && visibleWeeks.has(t.due_week)), [weekly, visibleWeeks]);
  useEffect(() => {
    ref.current?.scrollTo({ top: Math.max(0, (now.getHours() - START_H - 1) * HOUR_PX) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const colW = () => (ref.current ? (ref.current.clientWidth - 44) / days.length : 100);

  const drop = async (t: Task, dy: number, dcol: number) => {
    const mins = Math.round((dy / HOUR_PX) * 60 / 15) * 15;
    const start = at(t.due_date!, t.due_time ?? '09:00');
    const next = new Date(addDays(start, dcol).getTime() + mins * 60_000);
    await rt.service.update(t.path, { due_date: ymd(next), due_time: hhmm(next) }, { skipTodayCheck: true });
  };

  /** Schedule a flexible weekly or all-day task onto a concrete day (and optional HH:MM time slot) with Undo. */
  const scheduleAt = async (t: Task, dayKey: string, time: string | null) => {
    const prev = { due_date: t.due_date, due_time: t.due_time ?? null, due_week: t.due_week ?? null };
    await rt.service.update(t.path, { due_date: dayKey, due_time: time, due_week: null }, { skipTodayCheck: true });
    setPlacing(null);
    setDropTarget(null);
    showSnackbar({
      key: `tb-${t.id}`,
      message: time ? `Scheduled “${t.title}” for ${dayKey} at ${time}` : `Scheduled “${t.title}” for ${dayKey}`,
      action: {
        label: 'Undo',
        run: () => void rt.service.update(t.path, prev, { skipTodayCheck: true }),
      },
    });
  };

  const slotTimeFromY = (yOffset: number): string => {
    const rawMins = Math.round(((yOffset / HOUR_PX) * 60) / 30) * 30;
    const clamped = Math.max(0, Math.min((END_H - START_H) * 60 + 30, rawMins));
    const h = START_H + Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(Math.min(23, h)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };

  const findTaskByPath = (path: string): Task | undefined => weekly.find((x) => x.path === path) ?? tasks.find((x) => x.path === path);

  return (
    <div>
      {placing && (
        <div
          data-testid="timeblock-banner"
          className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-ink bg-card px-3 py-2 text-[14px] text-ink"
        >
          <span>
            Tap any day or hour slot to schedule <b>{placing.title}</b>
          </span>
          <button type="button" className="min-h-9 rounded-full px-3 text-[13px] font-medium text-pencil hover:bg-paper-2 hover:text-ink" onClick={() => setPlacing(null)}>
            Cancel
          </button>
        </div>
      )}
      {weekFlex.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-rule bg-card/60 px-2.5 py-2" data-testid="calendar-weekly-strip">
          <span className="mr-1 text-[12px] font-semibold uppercase tracking-wide text-pencil">Anytime this week</span>
          {weekFlex.map((t) => {
            const active = placing?.path === t.path;
            return (
              <span
                key={t.path}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/hacer-task', t.path);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                className={`inline-flex min-h-9 max-w-full items-center overflow-hidden rounded-full border text-[13px] transition-colors ${active ? 'border-ink bg-ink text-paper' : 'border-rule bg-paper text-ink hover:border-ink'}`}
              >
                <button type="button" className="max-w-44 truncate px-2.5 py-1 text-left" onClick={() => openTask(t)}>
                  {t.title} · {t.estimated_minutes}m
                </button>
                <button
                  type="button"
                  data-testid={`timeblock-${t.id}`}
                  aria-label={`Timeblock ${t.title}`}
                  title="Place onto a day or time slot (or drag)"
                  className={`grid size-8 shrink-0 place-items-center border-l ${active ? 'border-paper/30 text-paper' : 'border-rule text-pencil hover:bg-paper-2 hover:text-ink'}`}
                  onClick={() => setPlacing(active ? null : t)}
                >
                  <CalendarDays {...ICON} size={14} />
                </button>
              </span>
            );
          })}
        </div>
      )}
      <div className="grid border-b border-rule pl-11" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0,1fr))` }}>
        {days.map((d) => {
          const dayKey = ymd(d);
          return (
            <div
              key={dayKey}
              className={`py-1 text-center text-[13px] ${dayKey === ymd(now) ? 'font-bold text-ink' : 'text-ink-soft'} ${dropTarget === `day:${dayKey}` ? 'rounded bg-hl/40' : ''} ${placing ? 'cursor-pointer hover:bg-paper-2' : ''}`}
              onClick={() => placing && void scheduleAt(placing, dayKey, null)}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('text/hacer-task')) return;
                e.preventDefault();
                setDropTarget(`day:${dayKey}`);
              }}
              onDragLeave={() => setDropTarget((v) => (v === `day:${dayKey}` ? null : v))}
              onDrop={(e) => {
                const path = e.dataTransfer.getData('text/hacer-task');
                const t = path ? findTaskByPath(path) : undefined;
                if (!t) return;
                e.preventDefault();
                void scheduleAt(t, dayKey, null);
              }}
            >
              {d.toLocaleDateString(undefined, { weekday: 'short' })} {d.getDate()}
              <div className="flex flex-col gap-0.5 px-0.5">
                {tasks
                  .filter((t) => t.due_date === dayKey && !t.due_time)
                  .slice(0, 3)
                  .map((t) => (
                    <button
                      key={t.path}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/hacer-task', t.path);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      className="truncate rounded bg-paper-2 px-1 text-left text-[12px] text-ink"
                      onClick={(e) => {
                        e.stopPropagation();
                        openTask(t);
                      }}
                    >
                      {t.title}
                    </button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <div
        ref={ref}
        className="relative h-[60dvh] overflow-y-auto"
        onPointerDown={(e) => {
          if (placing) return;
          const el = (e.target as HTMLElement).closest('[data-block]') as HTMLElement | null;
          press.current = { x: e.clientX, y: e.clientY, t: Date.now(), path: el?.dataset.block ?? null, armed: false, timer: null };
          if (el) {
            const delay = e.pointerType === 'mouse' ? 0 : 350;
            press.current.timer = setTimeout(() => {
              if (press.current) {
                press.current.armed = true;
                if (navigator.vibrate) navigator.vibrate(10);
                setDrag({ path: el.dataset.block!, dy: 0, dcol: 0 });
              }
            }, delay);
          }
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p) return;
          if (!p.armed && p.timer && (Math.abs(e.clientX - p.x) > 8 || Math.abs(e.clientY - p.y) > 8)) {
            clearTimeout(p.timer);
            p.timer = null;
          }
          if (p.armed) setDrag({ path: p.path!, dy: e.clientY - p.y, dcol: Math.round((e.clientX - p.x) / colW()) });
        }}
        onPointerUp={(e) => {
          const p = press.current;
          press.current = null;
          if (p?.timer) clearTimeout(p.timer);
          if (p?.armed && drag) {
            const t = tasks.find((x) => x.path === drag.path);
            if (t && (Math.abs(drag.dy) > 6 || drag.dcol)) void drop(t, drag.dy, drag.dcol);
            setDrag(null);
            return;
          }
          if (p && !p.path && Math.abs(e.clientX - p.x) > 70 && Math.abs(e.clientY - p.y) < 40) onSwipe(e.clientX < p.x ? 1 : -1);
        }}
        style={{ touchAction: drag ? 'none' : 'pan-y' }}
      >
        <div className="relative" style={{ height: (END_H - START_H + 1) * HOUR_PX }}>
          {Array.from({ length: END_H - START_H + 1 }, (_, i) => (
            <div key={i} className="absolute inset-x-0 border-t border-rule" style={{ top: i * HOUR_PX }}>
              <span className={`absolute ${i === 0 ? 'top-0.5' : '-top-2'} left-0 w-10 bg-paper pr-1 text-right text-[11px] tabular-nums text-pencil`}>{String(START_H + i).padStart(2, '0')}:00</span>
            </div>
          ))}
          <div className="absolute inset-y-0 left-11 right-0 grid" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0,1fr))` }}>
            {days.map((d) => {
              const key = ymd(d);
              const top = (dt: Date) => ((dt.getHours() + dt.getMinutes() / 60 - START_H) * HOUR_PX);
              return (
                <div
                  key={key}
                  data-testid={`calendar-col-${key}`}
                  className={`relative border-l border-rule ${dropTarget === `col:${key}` ? 'bg-hl/20' : ''} ${placing ? 'cursor-crosshair' : ''}`}
                  onClick={(e) => {
                    if (!placing || (e.target as HTMLElement).closest('[data-block]')) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    void scheduleAt(placing, key, slotTimeFromY(e.clientY - rect.top));
                  }}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes('text/hacer-task')) return;
                    e.preventDefault();
                    setDropTarget(`col:${key}`);
                  }}
                  onDragLeave={() => setDropTarget((v) => (v === `col:${key}` ? null : v))}
                  onDrop={(e) => {
                    const path = e.dataTransfer.getData('text/hacer-task');
                    const t = path ? findTaskByPath(path) : undefined;
                    if (!t) return;
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    void scheduleAt(t, key, slotTimeFromY(e.clientY - rect.top));
                  }}
                >
                  {busy
                    .filter((b) => ymd(b.start) === key)
                    .map((b, i) => (
                      <div key={i} className="absolute inset-x-0.5 overflow-hidden rounded bg-pencil/20 px-1 text-[11px] text-ink-soft" style={{ top: top(b.start), height: Math.max(18, ((b.end.getTime() - b.start.getTime()) / 3_600_000) * HOUR_PX) }}>
                        {b.title}
                      </div>
                    ))}
                  {tasks
                    .filter((t) => t.due_date === key && t.due_time)
                    .map((t) => {
                      const s = at(t.due_date!, t.due_time);
                      const dragging = drag?.path === t.path;
                      return (
                        <button
                          key={t.path}
                          type="button"
                          data-block={t.path}
                          className={`absolute inset-x-0.5 overflow-hidden rounded border-l-4 px-1 py-0.5 text-left text-[12px] ${t.estimated_minutes <= 30 ? 'truncate whitespace-nowrap leading-4' : 'leading-tight'} ${t.status === 'done' ? 'border-pencil bg-paper-2 text-pencil line-through' : 'border-ink bg-card text-ink shadow-sm'} ${dragging ? 'z-10 opacity-80 ring-2 ring-ink' : ''}`}
                          style={{ top: top(s), height: Math.max(24, (t.estimated_minutes / 60) * HOUR_PX), transform: dragging ? `translate(calc(${drag!.dcol} * 100%), ${drag!.dy}px)` : undefined }}
                          onClick={() => !drag && openTask(t)}
                        >
                          <b>{t.due_time}</b> {t.title}
                        </button>
                      );
                    })}
                  {key === ymd(now) && now.getHours() >= START_H && <div aria-hidden className="absolute inset-x-0 border-t-2 border-pen-red" style={{ top: top(now) }} />}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function Month({ anchor, tasks, onDay }: { anchor: Date; tasks: Task[]; onDay: (d: Date) => void }) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = startOfWeek(first);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const today = ymd(new Date());
  return (
    <div className="grid grid-cols-7 gap-px rounded-lg border border-rule bg-rule" data-testid="month">
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
        <div key={d} className="bg-paper py-1 text-center text-[12px] text-pencil">
          {d}
        </div>
      ))}
      {cells.map((d) => {
        const list = tasks.filter((t) => t.due_date === ymd(d));
        const out = d.getMonth() !== anchor.getMonth();
        return (
          <button key={ymd(d)} type="button" onClick={() => onDay(d)} className={`flex min-h-16 flex-col items-start gap-0.5 bg-paper p-1 text-left ${out ? 'opacity-40' : ''}`}>
            <span className={`text-[13px] ${ymd(d) === today ? 'rounded-full bg-ink px-1.5 font-bold text-paper' : 'text-ink'}`}>{d.getDate()}</span>
            {list.slice(0, 2).map((t) => (
              <span key={t.path} className={`w-full truncate text-[11px] ${t.status === 'done' ? 'text-pencil line-through' : 'text-ink-soft'}`}>
                {t.title}
              </span>
            ))}
            {list.length > 2 && <span className="text-[11px] text-pencil">+{list.length - 2}</span>}
          </button>
        );
      })}
    </div>
  );
}

function Agenda({ from, tasks, weekly }: { from: Date; tasks: Task[]; weekly: Task[] }) {
  const { openTask } = useApp();
  const start = ymd(from);
  const end = ymd(addDays(from, 30));
  const startW = isoWeek(from);
  const endW = isoWeek(addDays(from, 30));
  const busy = useRangeBusy(from, addDays(from, 30));
  const days = new Map<string, { time: string; title: string; task?: Task }[]>();
  for (const t of tasks) if (t.due_date! >= start && t.due_date! <= end && t.status !== 'done') days.set(t.due_date!, [...(days.get(t.due_date!) ?? []), { time: t.due_time ?? '', title: t.title, task: t }]);
  for (const b of busy) days.set(ymd(b.start), [...(days.get(ymd(b.start)) ?? []), { time: hhmm(b.start), title: b.title ?? 'Busy' }]);
  const flex = weekly.filter((t) => t.due_week && t.due_week >= startW && t.due_week <= endW).sort((a, b) => (a.due_week! < b.due_week! ? -1 : a.due_week! > b.due_week! ? 1 : a.title.localeCompare(b.title)));
  const flexGroups = new Map<string, Task[]>();
  for (const t of flex) flexGroups.set(t.due_week!, [...(flexGroups.get(t.due_week!) ?? []), t]);
  const keys = [...days.keys()].sort();
  if (!keys.length && !flex.length) return <Empty>Nothing coming up in the next 30 days.</Empty>;
  return (
    <div data-testid="agenda">
      {[...flexGroups.entries()].map(([w, list]) => (
        <div key={w} className="mb-2">
          <h3 className="sticky top-0 bg-paper py-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">Anytime · {weekLabel(w)?.text ?? w}</h3>
          {list.map((t) => (
            <button key={t.path} type="button" className="flex min-h-12 w-full items-center gap-3 border-b border-rule text-left text-[15px] text-ink" onClick={() => openTask(t)}>
              <span className="w-12 shrink-0 text-[13px] text-pencil">week</span>
              <span className="truncate">{t.title}</span>
            </button>
          ))}
        </div>
      ))}
      {keys.map((k) => (
        <div key={k} className="mb-2">
          <h3 className="sticky top-0 bg-paper py-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">{new Date(`${k}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}</h3>
          {days
            .get(k)!
            .sort((a, b) => (a.time || '99') < (b.time || '99') ? -1 : 1)
            .map((e, i) => (
              <button key={i} type="button" disabled={!e.task} className={`flex min-h-12 w-full items-center gap-3 border-b border-rule text-left text-[15px] ${e.task ? 'text-ink' : 'text-pencil'}`} onClick={() => e.task && openTask(e.task)}>
                <span className="w-12 shrink-0 tabular-nums text-pencil">{e.time || 'all day'}</span>
                <span className="truncate">{e.title}</span>
              </button>
            ))}
        </div>
      ))}
    </div>
  );
}
