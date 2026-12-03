// Calendar (spec §4): tasks with a due_date.
// Phone: a clean month grid with dots and the chosen day's list below (the pattern people know from
// their phone's calendar app). Wider screens: react-big-calendar month / week / agenda.
import { format, getDay, parse, startOfWeek } from 'date-fns';
import { enGB } from 'date-fns/locale';
import { useMemo, useState } from 'react';
import { Calendar, dateFnsLocalizer, Views, type View } from 'react-big-calendar';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import { eventSpan, isDeepWork, isQuickWin, timeOf, withDueDates, ymd, type Task } from '../core';
import { useMediaQuery } from './hooks';

const localizer = dateFnsLocalizer({ format, parse, startOfWeek: (d: Date) => startOfWeek(d, { weekStartsOn: 1 }), getDay, locales: { 'en-GB': enGB } });

interface Ev {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  task: Task;
}

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function PhoneMonth({ tasks, onOpen }: { tasks: Task[]; onOpen: (t: Task) => void }) {
  const today = ymd(new Date());
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [day, setDay] = useState(today);
  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of withDueDates(tasks)) m.set(t.due_date!, [...(m.get(t.due_date!) ?? []), t]);
    return m;
  }, [tasks]);
  const offset = (month.getDay() + 6) % 7;
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - offset + i));
  const trimmed = days.slice(0, days[35].getMonth() !== month.getMonth() ? 35 : 42);
  const list = (byDay.get(day) ?? []).slice().sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done'));
  const nav = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

  return (
    <div data-testid="calendar" className="rounded-2xl border border-rule bg-card font-sans">
      <div className="flex items-center gap-1 px-2 pt-2">
        <span className="ml-2 mr-auto text-[17px] font-semibold text-ink">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
        <button type="button" aria-label="Previous month" className="grid size-12 place-items-center rounded-full text-ink-soft hover:bg-paper-2" onClick={() => nav(-1)}>
          ‹
        </button>
        <button
          type="button"
          className="min-h-12 rounded-full px-3 text-[14px] text-ink-soft hover:bg-paper-2"
          onClick={() => {
            const d = new Date();
            setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
            setDay(today);
          }}
        >
          Today
        </button>
        <button type="button" aria-label="Next month" className="grid size-12 place-items-center rounded-full text-ink-soft hover:bg-paper-2" onClick={() => nav(1)}>
          ›
        </button>
      </div>
      <div className="grid grid-cols-7 px-1 pb-1 text-center text-[12px] font-medium text-pencil">
        {WEEKDAYS.map((w, i) => (
          <span key={i} className="py-1">
            {w}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 px-1 pb-2" role="grid">
        {trimmed.map((d) => {
          const key = ymd(d);
          const inMonth = d.getMonth() === month.getMonth();
          const items = byDay.get(key) ?? [];
          const open = items.filter((t) => t.status !== 'done');
          const selected = key === day;
          return (
            <button
              key={key}
              type="button"
              role="gridcell"
              aria-selected={selected}
              aria-label={`${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, ${items.length} tasks`}
              onClick={() => setDay(key)}
              className="flex h-12 flex-col items-center justify-center gap-0.5"
            >
              <span
                className={`grid size-8 place-items-center rounded-full text-[15px] tabular-nums ${
                  selected ? 'bg-ink font-semibold text-paper' : key === today ? 'font-semibold text-pen-red' : inMonth ? 'text-ink' : 'text-pencil/60'
                }`}
              >
                {d.getDate()}
              </span>
              <span className="flex h-1.5 gap-0.5">
                {open.slice(0, 3).map((t) => (
                  <span key={t.path} className={`size-1.5 rounded-full ${isQuickWin(t) ? 'bg-hl' : isDeepWork(t) ? 'bg-pencil' : 'bg-ink-soft'}`} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <div className="border-t border-rule px-3 pb-2">
        <p className="pt-3 text-[13px] font-medium text-pencil">{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        {list.length === 0 ? (
          <p className="flex h-12 items-center text-[15px] text-pencil">Nothing due.</p>
        ) : (
          <ul>
            {list.map((t) => (
              <li key={t.path}>
                <button type="button" data-testid="cal-event" onClick={() => onOpen(t)} className="flex min-h-12 w-full items-center gap-3 text-left">
                  <span className={`h-8 w-1 shrink-0 rounded-full ${isQuickWin(t) ? 'bg-hl' : isDeepWork(t) ? 'bg-pencil' : 'bg-ink-soft'}`} />
                  <span className={`min-w-0 flex-1 truncate text-[15px] ${t.status === 'done' ? 'text-pencil line-through' : 'text-ink'}`}>{t.title}</span>
                  <span className="shrink-0 text-[13px] tabular-nums text-pencil">{timeOf(t) ? `${timeOf(t)} · ` : ''}{t.estimated_minutes} min</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function CalendarView({ tasks, onOpen }: { tasks: Task[]; onOpen: (t: Task) => void }) {
  const phone = !useMediaQuery('(min-width: 768px)');
  const [view, setView] = useState<View>(Views.MONTH);
  const [date, setDate] = useState(new Date());
  const events = useMemo<Ev[]>(
    () =>
      withDueDates(tasks).map((t) => {
        const span = eventSpan(t)!;
        return { title: `${t.title} · ${t.estimated_minutes}m`, start: span.start, end: span.allDay ? span.start : span.end, allDay: span.allDay, task: t };
      }),
    [tasks],
  );
  if (phone) return <PhoneMonth tasks={tasks} onOpen={onOpen} />;
  return (
    <div className="h-[70vh] min-h-[520px] rounded-2xl border border-rule bg-card p-2 font-sans" data-testid="calendar">
      <Calendar<Ev>
        localizer={localizer}
        culture="en-GB"
        events={events}
        view={view}
        onView={setView}
        date={date}
        onNavigate={setDate}
        views={[Views.MONTH, Views.WEEK, Views.AGENDA]}
        popup
        onSelectEvent={(e) => onOpen(e.task)}
        eventPropGetter={(e) => {
          const t = e.task;
          const done = t.status === 'done';
          return {
            style: {
              background: isQuickWin(t) && !done ? 'var(--hl)' : 'var(--paper-2)',
              color: isQuickWin(t) && !done ? 'var(--hl-ink)' : isDeepWork(t) ? 'var(--pencil)' : 'var(--ink)',
              border: '1px solid var(--rule)',
              textDecoration: done ? 'line-through' : undefined,
            },
          };
        }}
      />
    </div>
  );
}
