// Review → Insights: charts of what got done, when, where the time went, what's open, and habits.
// Plain SVG/CSS (no chart library) in the notebook palette; every chart has a text summary for screen readers.
import { useMemo, useState } from 'react';
import { addedVsDone, areaOf, byProject, doneByDay, habitRates, openBreakdown, rangeTotals, rhythm, sizeMix } from '../core';
import { tasksFromFiles } from '../app/taskService';
import { useApp } from './ctx';
import { useHabits } from './round3';
import { SectionTitle, note } from './kit';

const card = 'rounded-xl border border-rule bg-card p-3';
const title = 'text-[14px] font-semibold text-ink';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;

/** Vertical bars. `peak` marks the biggest. */
function Columns({ values, labels, every = 1, height = 96, label, color = 'var(--ink)' }: { values: number[]; labels: string[]; every?: number; height?: number; label: string; color?: string }) {
  const max = Math.max(1, ...values);
  const peak = values.indexOf(Math.max(...values));
  return (
    <div role="img" aria-label={label}>
      <div className="flex items-end gap-[2px]" style={{ height }}>
        {values.map((v, i) => (
          <div key={i} className="flex h-full flex-1 flex-col justify-end" title={`${labels[i]}: ${v}`}>
            <div className="w-full rounded-t-sm" style={{ height: `${(v / max) * 100}%`, minHeight: v ? 2 : 0, background: i === peak && v ? 'var(--hl)' : color, opacity: i === peak && v ? 1 : 0.8 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex h-4 gap-[2px]">
        {labels.map((l, i) => (
          <span key={i} className="relative flex-1">
            {i % every === 0 && <span className="absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap text-[10px] text-pencil">{l}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bars with a label and a value on each row. */
function Bars({ rows, label, color = 'var(--ink)' }: { rows: { label: string; value: number; text: string; color?: string }[]; label: string; color?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="flex flex-col gap-1.5" aria-label={label}>
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(4.5rem,30%)_1fr_auto] items-center gap-2 text-[13px]">
          <span className="truncate text-ink-soft" title={r.label}>
            {r.label}
          </span>
          <span className="h-3 overflow-hidden rounded-full bg-[var(--paper-2)]">
            <span className="block h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? color }} />
          </span>
          <span className="tabular-nums text-ink">{r.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Two series over the same x labels. */
function Lines({ a, b, labels, label }: { a: { name: string; values: number[] }; b: { name: string; values: number[] }; labels: string[]; label: string }) {
  const W = 300;
  const H = 100;
  const max = Math.max(1, ...a.values, ...b.values);
  const pts = (vs: number[]) => vs.map((v, i) => `${(i / Math.max(1, vs.length - 1)) * W},${H - (v / max) * (H - 8) - 4}`).join(' ');
  return (
    <div role="img" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full overflow-visible" preserveAspectRatio="none">
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="var(--rule)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        <polyline points={pts(b.values)} fill="none" stroke="var(--pencil)" strokeWidth={2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        <polyline points={pts(a.values)} fill="none" stroke="var(--ink)" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-pencil">
        <span>{labels[0]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
      <div className="mt-1 flex gap-4 text-[12px] text-ink-soft">
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-ink" /> {a.name}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-pencil" /> {b.name}
        </span>
      </div>
    </div>
  );
}

/** One bar split into parts (what's open). */
function Stack({ parts, label }: { parts: { label: string; count: number; color: string }[]; label: string }) {
  const total = Math.max(1, parts.reduce((s, p) => s + p.count, 0));
  const shown = parts.filter((p) => p.count);
  return (
    <div role="img" aria-label={label}>
      <div className="flex h-5 overflow-hidden rounded-full bg-[var(--paper-2)]">
        {shown.map((p) => (
          <div key={p.label} title={`${p.label}: ${p.count}`} style={{ width: `${(p.count / total) * 100}%`, background: p.color }} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-soft">
        {parts.map((p) => (
          <span key={p.label} className="flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-full" style={{ background: p.color }} />
            {p.label} <b className="tabular-nums text-ink">{p.count}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

function Tile({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-xl border border-rule bg-card px-2 py-3 text-center">
      <p className="text-[22px] font-semibold leading-none text-ink tabular-nums">{value}</p>
      <p className="mt-1 text-[12px] text-pencil">{label}</p>
    </div>
  );
}

const OPEN_COLORS: Record<string, string> = { Overdue: 'var(--pen-red)', Today: 'var(--ink)', Inbox: 'var(--hl)', Later: 'var(--pencil)', Waiting: 'var(--margin)', Snoozed: 'var(--rule)' };

export function Insights() {
  const { files, logs, allTasks } = useApp();
  const { habits, logs: journals } = useHabits();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  // Archived tasks count too: finished work moves to /_Archive after a while.
  const all = useMemo(() => tasksFromFiles(files, (p) => p.toLowerCase().endsWith('.md') && ['inbox', 'project', 'legacy', 'archive'].includes(areaOf(p))), [files]);
  const data = useMemo(() => {
    const perDay = doneByDay(all, logs, days);
    const weeks = days === 7 ? 6 : days === 30 ? 8 : 13;
    return {
      perDay,
      totals: rangeTotals(perDay),
      weekly: addedVsDone(all, logs, weeks),
      projects: byProject(all, logs, days),
      rhythm: rhythm(all, logs, Math.max(days, 30)),
      open: openBreakdown(allTasks),
      sizes: sizeMix(allTasks),
    };
  }, [all, allTasks, logs, days]);
  const rates = useMemo(() => habitRates(habits, journals, days), [habits, journals, days]);

  const { perDay, totals, weekly, projects, open, sizes } = data;
  const dayLabels = perDay.map((p) => {
    const d = new Date(`${p.date}T00:00:00`);
    return days === 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : `${d.getDate()}/${d.getMonth() + 1}`;
  });
  const topProjects = projects.length > 6 ? [...projects.slice(0, 5), { name: 'Other', minutes: projects.slice(5).reduce((s, p) => s + p.minutes, 0), count: projects.slice(5).reduce((s, p) => s + p.count, 0) }] : projects;
  const peakHour = data.rhythm.hours.indexOf(Math.max(...data.rhythm.hours));
  const peakDay = data.rhythm.weekdays.indexOf(Math.max(...data.rhythm.weekdays));
  const anyDone = totals.done > 0 || data.rhythm.hours.some(Boolean);
  const addedTotal = weekly.reduce((s, w) => s + w.added, 0);
  const doneTotal = weekly.reduce((s, w) => s + w.done, 0);
  const openTotal = open.reduce((s, o) => s + o.count, 0);

  return (
    <div className="mt-6 flex flex-col gap-3" data-testid="insights">
      <SectionTitle
        right={
          <span className="flex gap-1" role="radiogroup" aria-label="Range">
            {([7, 30, 90] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={days === d} className={`min-h-9 rounded-full px-3 text-[13px] ${days === d ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`} onClick={() => setDays(d)}>
                {d}d
              </button>
            ))}
          </span>
        }
      >
        Insights
      </SectionTitle>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Tile value={String(totals.done)} label="finished" />
        <Tile value={`${totals.hours} h`} label="of work cleared" />
        <Tile value={String(totals.perDay)} label="a day on average" />
        <Tile value={totals.best ? String(totals.best.done) : '–'} label={totals.best ? `best day (${new Date(`${totals.best.date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })})` : 'best day'} />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <section className={card}>
          <p className={title}>Finished each day</p>
          <Columns values={perDay.map((p) => p.done)} labels={dayLabels} every={days === 7 ? 1 : days === 30 ? 5 : 15} label={`Tasks finished each day over the last ${days} days, ${totals.done} in total.`} />
        </section>

        <section className={card}>
          <p className={title}>Added vs finished, by week</p>
          <Lines
            a={{ name: 'Finished', values: weekly.map((w) => w.done) }}
            b={{ name: 'Added', values: weekly.map((w) => w.added) }}
            labels={weekly.map((w) => new Date(`${w.week}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}
            label={`Over ${weekly.length} weeks you added ${addedTotal} tasks and finished ${doneTotal}.`}
          />
          <p className={`${note} mt-1 text-[13px]`}>{doneTotal >= addedTotal ? 'You’re finishing more than you add. The list is shrinking.' : `You added ${addedTotal - doneTotal} more than you finished. Worth a weekly review?`}</p>
        </section>

        <section className={card}>
          <p className={title}>Where the time went</p>
          {topProjects.length ? (
            <Bars label="Estimated hours of finished work by project" rows={topProjects.map((p) => ({ label: p.name, value: p.minutes, text: p.minutes >= 60 ? `${Math.round(p.minutes / 6) / 10} h` : `${p.minutes}m` }))} />
          ) : (
            <p className={note}>Finish a few tasks and this shows which projects take your time.</p>
          )}
        </section>

        <section className={card}>
          <p className={title}>When you get things done</p>
          {anyDone ? (
            <>
              <Columns values={data.rhythm.hours} labels={data.rhythm.hours.map((_, h) => hourLabel(h))} every={6} height={64} label={`Tasks finished by hour of day. Busiest around ${hourLabel(peakHour)}.`} />
              <div className="mt-2">
                <Bars label="Tasks finished by weekday" rows={WEEKDAYS.map((d, i) => ({ label: d, value: data.rhythm.weekdays[i], text: String(data.rhythm.weekdays[i]), color: i === peakDay ? 'var(--hl)' : undefined }))} />
              </div>
              <p className={`${note} mt-1 text-[13px]`}>
                Your best time is around {hourLabel(peakHour)}, and your best day is {WEEKDAYS[peakDay]}. Put deep work there.
              </p>
            </>
          ) : (
            <p className={note}>Nothing finished yet in this range.</p>
          )}
        </section>

        <section className={card}>
          <p className={title}>Open right now · {openTotal}</p>
          <Stack parts={open.map((o) => ({ ...o, color: OPEN_COLORS[o.label] }))} label={open.map((o) => `${o.label} ${o.count}`).join(', ')} />
        </section>

        <section className={card}>
          <p className={title}>Open work by size</p>
          <Bars label="Open tasks by size" rows={sizes.map((s) => ({ label: s.label, value: s.count, text: s.count ? `${s.count} · ${s.minutes >= 60 ? `${Math.round(s.minutes / 6) / 10}h` : `${s.minutes}m`}` : '–' }))} />
          <p className={`${note} mt-1 text-[13px]`}>{(() => {
            const total = sizes.reduce((s, x) => s + x.minutes, 0);
            return total ? `About ${Math.round(total / 6) / 10} hours of work in total.` : 'Nothing open.';
          })()}</p>
        </section>

        {rates.length > 0 && (
          <section className={`${card} md:col-span-2`}>
            <p className={title}>Habits, last {days} days</p>
            <Bars label="Habit completion rate" rows={rates.map((r) => ({ label: `${r.habit.icon} ${r.habit.name}`, value: r.rate, text: `${Math.round(r.rate * 100)}% · ${r.hit}/${r.scheduled}`, color: r.rate >= 0.8 ? 'var(--hl)' : undefined }))} />
          </section>
        )}
      </div>
    </div>
  );
}
