// Habits: the Habits screen, the row on Today, one habit in full, and setting one up. Forming a habit is
// about a cue you already have, a version small enough for a bad day, and not missing twice, so those are
// what the screens put first. The thinking behind it is in core/habits.ts.
import { useMemo, useRef, useState } from 'react';
import { settings } from '../app/settings';
import { habitsFromFiles } from '../app/taskService';
import {
  asDayPart, DAY_PARTS, dayState, habitAdvice, habitId, HABIT_IDEAS, habitLetter, habitLine, habitTitle, iconFrom, heatmap, isDone, isForToday, isPaused, newHabit, parseYmd, PART_LABEL, REST, settledToday, SMALL, stageOf, startOf, streak, strength, timesDone, todayStr, togglePause, weekCount,
  type DayLog, type Habit, type HabitAdvice,
} from '../core';
import { useApp } from './ctx';
import { useSettings } from './hooks';
import { Empty, SectionTitle, Sheet, Toggle, btn, chip, ghost, h3, input, note, section } from './kit';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const small = 'min-h-11 shrink-0 rounded-md px-3 text-[14px] font-medium';

export function useHabits(): { habits: Habit[]; logs: Map<string, DayLog> } {
  const { files } = useApp();
  return useMemo(() => habitsFromFiles(files), [files]);
}

/**
 * Can this device draw it? Newer emojis picked on one device can be missing on another, and show as an empty
 * box or fall apart into several pictures. Those show the habit's first letter instead.
 */
const drawn = new Map<string, boolean>();
function canDraw(icon: string): boolean {
  if (!icon) return true;
  const known = drawn.get(icon);
  if (known !== undefined) return known;
  let ok = true;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 40;
    const x = c.getContext('2d', { willReadFrequently: true });
    if (x) {
      x.font = '20px sans-serif';
      x.textBaseline = 'top';
      const picture = (s: string, colour = '#000') => {
        x.clearRect(0, 0, 40, 40);
        x.fillStyle = colour;
        x.fillText(s, 4, 4);
        return x.getImageData(0, 0, 40, 40).data.join();
      };
      const mine = picture(icon);
      ok =
        x.measureText(icon).width <= 36 &&
        mine !== picture('') &&
        // U+10FFFF is never a character, so it looks like whatever "missing" looks like here…
        mine !== picture('\u{10FFFF}') &&
        // …unless the box has the code written in it. But emojis bring their own colours, and a box takes the text's.
        (!/\p{Emoji_Presentation}|[\u{1F900}-\u{1FAFF}]/u.test(icon) || mine === picture(icon, '#f00'));
    }
  } catch {
    /* can't tell: show it as it is */
  }
  drawn.set(icon, ok);
  return ok;
}

function HabitIcon({ habit: h }: { habit: Habit }) {
  return h.icon && canDraw(h.icon) ? <span aria-hidden>{h.icon}</span> : <span aria-hidden className="text-[0.85em] font-semibold text-ink-soft">{habitLetter(h)}</span>;
}

const howOften = (h: Habit) => (h.perWeek ? `${h.perWeek} time${h.perWeek === 1 ? '' : 's'} a week` : h.days.length === 7 ? 'Every day' : h.days.map((d) => DAY_NAMES[d]).join(', '));
const amount = (h: Habit, v: unknown) => `${typeof v === 'number' ? v : 0}/${h.target}${h.unit ? ` ${h.unit}` : ''}`;
const fromMonday = (days: number[]) => [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** Save one habit (new or changed), keeping its place in the list. */
function useSaveHabit() {
  const { rt } = useApp();
  const { habits } = useHabits();
  return async (h: Habit) => {
    let id = h.id;
    if (!id) {
      const base = habitId(h.name);
      id = base;
      for (let n = 2; habits.some((x) => x.id === id); n++) id = `${base}_${n}`;
    }
    const next = { ...h, id, name: h.name.trim(), days: fromMonday(h.days), started: h.started ?? (h.id ? null : todayStr()) };
    await rt.service.saveHabits(habits.some((x) => x.id === id) ? habits.map((x) => (x.id === id ? next : x)) : [...habits, next]);
  };
}

/** How settled it is: a bar that climbs as you do it, and barely dips when you miss one. */
function Strength({ habit: h, logs, wide }: { habit: Habit; logs: Map<string, DayLog>; wide?: boolean }) {
  const s = strength(h, logs);
  return (
    <span className="flex items-center gap-2" title={`${Math.round(s * 100)}% settled`}>
      <span className={`h-1.5 overflow-hidden rounded-full bg-paper-2 ${wide ? 'flex-1' : 'w-16'}`}>
        <span className="block h-full rounded-full bg-ink" style={{ width: `${Math.max(3, s * 100)}%` }} />
      </span>
      <span className="text-[12px] text-pencil">{stageOf(s)}</span>
    </span>
  );
}

/** One useful suggestion, with a button that does it. */
function Advice({ habit: h, advice: a, onEdit }: { habit: Habit; advice: HabitAdvice; onEdit: () => void }) {
  const save = useSaveHabit();
  const key = `habitAdvice.${h.id}.${a.kind}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return Number(localStorage.getItem(key) ?? 0) > Date.now();
    } catch {
      return false;
    }
  });
  if (hidden) return null;
  const later = () => {
    setHidden(true);
    try {
      localStorage.setItem(key, String(Date.now() + (a.kind === 'comeback' || a.kind === 'milestone' ? 20 : 24 * 14) * 3_600_000));
    } catch {
      /* private mode: just for now */
    }
  };
  const act: [string, () => void] | null =
    a.kind === 'smaller' ? ['Add a small version', onEdit]
    : a.kind === 'fewer' ? [`Make it ${a.perWeek} a week`, () => void save({ ...h, perWeek: a.perWeek, days: [0, 1, 2, 3, 4, 5, 6] })]
    : a.kind === 'dayoff' ? ['Take it off', () => void save({ ...h, days: a.days })]
    : a.kind === 'more' ? [`Make it ${a.target}`, () => void save({ ...h, target: a.target })]
    : null;
  return (
    <div className="mt-1 flex flex-col gap-1 rounded-lg bg-[color-mix(in_srgb,var(--hl)_22%,var(--card))] px-3 py-2" data-testid="habit-advice">
      <p className="text-[14px] leading-relaxed text-ink">
        {a.kind === 'milestone' ? '🎉 ' : ''}
        {a.text}
      </p>
      <div className="flex flex-wrap gap-1">
        {act && (
          <button type="button" className={`${small} bg-ink text-paper`} onClick={act[1]}>
            {act[0]}
          </button>
        )}
        <button type="button" className={`${small} text-ink-soft hover:bg-paper-2`} onClick={later}>
          {act ? 'Not now' : 'OK'}
        </button>
      </div>
    </div>
  );
}

/** Done / small version / rest, for today. */
function TodayButtons({ habit: h, logs }: { habit: Habit; logs: Map<string, DayLog> }) {
  const { rt } = useApp();
  const v = logs.get(todayStr())?.habits[h.id];
  const log = (value?: number | boolean | typeof SMALL | typeof REST) => void rt.service.logHabit(h, value === undefined ? {} : { value });
  const plain = `${small} border border-rule text-ink-soft hover:border-ink`;
  if (v === REST || v === SMALL || (h.kind === 'bool' && v === true))
    return (
      <button type="button" className={plain} onClick={() => log(h.kind === 'bool' ? false : 0)} aria-label={`Undo today: ${h.name}`}>
        {v === REST ? 'Resting today' : v === SMALL ? 'Small version ✓' : 'Done ✓'}
      </button>
    );
  return (
    <span className="flex flex-wrap gap-1">
      {h.kind === 'count' ? (
        <>
          {typeof v === 'number' && v > 0 && (
            <button type="button" className={plain} aria-label={`${h.name}: less`} onClick={() => log(Math.max(0, v - h.step))}>
              −
            </button>
          )}
          <button type="button" className={`${small} ${isDone(h, v) ? 'border border-rule text-ink-soft' : 'bg-ink text-paper'}`} aria-label={`${h.name}: add ${h.step}`} onClick={() => log()}>
            {isDone(h, v) ? `${amount(h, v)} ✓` : `+${h.step}`}
          </button>
        </>
      ) : (
        <button type="button" className={`${small} bg-ink text-paper`} aria-label={`${h.name}: done`} onClick={() => log(true)}>
          Done
        </button>
      )}
      {h.small && !(typeof v === 'number' && v > 0) && (
        <button type="button" className={plain} aria-label={`${h.name}: small version, ${h.small}`} onClick={() => log(SMALL)}>
          Just {h.small}
        </button>
      )}
    </span>
  );
}

/** A day before the habit began isn't a missed one. */
const stateSince = (h: Habit, logs: Map<string, DayLog>, from: string | null, date: string) => (from && date < from ? 'off' : dayState(h, date, logs.get(date)?.habits[h.id]));

/** The last seven days as dots. */
function WeekDots({ habit: h, logs }: { habit: Habit; logs: Map<string, DayLog> }) {
  const from = startOf(h, logs);
  return (
    <span className="flex gap-1" aria-hidden>
      {lastDays(7).map((date) => {
        const st = stateSince(h, logs, from, date);
        return <span key={date} className={`size-2.5 rounded-full ${st === 'done' ? 'bg-ink' : st === 'small' ? 'bg-ink/45' : st === 'missed' && date !== todayStr() ? 'border border-pencil' : 'bg-rule'}`} />;
      })}
    </span>
  );
}
const lastDays = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date();
    return todayStr(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (n - 1 - i)));
  });

const streakText = (h: Habit, logs: Map<string, DayLog>, forgiving: boolean) => {
  const s = streak(h, logs, new Date(), forgiving);
  return s.current > 1 ? `${s.current} ${s.unit}s 🔥` : '';
};

/** One habit on another page (a goal it belongs to): how it's going, and today's buttons. */
export function LinkedHabit({ id }: { id: string }) {
  const { habits, logs } = useHabits();
  const { forgivingStreaks } = useSettings();
  const h = habits.find((x) => x.id === id);
  if (!h) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-rule/70 py-3" data-testid="linked-habit">
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-[16px] font-medium text-ink">
          <HabitIcon habit={h} /> {h.name}
        </span>
        <span className="block text-[13px] text-pencil">{[howOften(h), h.perWeek ? `${weekCount(h, logs)}/${h.perWeek} this week` : '', streakText(h, logs, forgivingStreaks)].filter(Boolean).join(' · ')}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
          <WeekDots habit={h} logs={logs} />
          <Strength habit={h} logs={logs} />
        </span>
      </span>
      {isForToday(h) && <TodayButtons habit={h} logs={logs} />}
    </div>
  );
}

// ---------- the screen ----------

export function HabitsView() {
  const { habits, logs } = useHabits();
  const { forgivingStreaks } = useSettings();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Habit | null>(null);
  const today = habits.filter((h) => isForToday(h));
  const left = today.filter((h) => !settledToday(h, logs));
  const settled = today.filter((h) => settledToday(h, logs));
  const other = habits.filter((h) => !isForToday(h));
  // One suggestion at a time: the first habit (still to do first) that has one.
  const hint = [...left, ...settled].map((h) => ({ h, a: habitAdvice(h, logs) })).find((x) => x.a);
  const shown = habits.find((h) => h.id === open);

  const row = (h: Habit) => (
    <li key={h.id} className="border-b border-rule/70 py-3" data-testid="habit-item">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="button" className="flex min-w-0 flex-1 basis-60 items-center gap-3 text-left" onClick={() => setOpen(h.id)}>
          <span className="grid size-11 shrink-0 place-items-center rounded-full text-[22px]" style={{ background: isDone(h, logs.get(todayStr())?.habits[h.id]) ? 'var(--hl)' : 'var(--paper-2)' }}>
            <HabitIcon habit={h} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] font-medium leading-snug text-ink">{h.name}</span>
            <span className="block text-[13px] text-pencil">{[h.cue || howOften(h), h.kind === 'count' && isForToday(h) ? amount(h, logs.get(todayStr())?.habits[h.id]) : '', h.perWeek ? `${weekCount(h, logs)}/${h.perWeek} this week` : '', streakText(h, logs, forgivingStreaks)].filter(Boolean).join(' · ')}</span>
            <span className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
              <WeekDots habit={h} logs={logs} />
              <Strength habit={h} logs={logs} />
            </span>
          </span>
        </button>
        {isForToday(h) && <TodayButtons habit={h} logs={logs} />}
      </div>
      {hint?.h === h && <Advice key={hint.a!.kind} habit={h} advice={hint.a!} onEdit={() => setEditing(h)} />}
    </li>
  );

  return (
    <div data-testid="habits">
      {habits.length === 0 ? (
        <div className="flex flex-col gap-3">
          <Empty action={{ label: 'Start a habit', onClick: () => setEditing(newHabit()) }}>Pick one thing you’d like to do without thinking about it. Start small: turning up is what makes it stick.</Empty>
          <Ideas taken={[]} onPick={setEditing} />
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[15px] text-ink-soft">
              {today.length ? (left.length ? `${settled.length} of ${today.length} done today` : 'All done for today ✓') : 'Nothing scheduled today'}
            </p>
            <button type="button" className={`${small} border border-rule text-ink hover:border-ink`} onClick={() => setEditing(newHabit())} data-testid="add-habit">
              + New habit
            </button>
          </div>
          {left.length > 0 && <ul>{left.map(row)}</ul>}
          {settled.length > 0 && (
            <>
              <SectionTitle>Done today</SectionTitle>
              <ul>{settled.map(row)}</ul>
            </>
          )}
          {other.length > 0 && (
            <>
              <SectionTitle>Not today</SectionTitle>
              <ul>{other.map(row)}</ul>
            </>
          )}
          <SectionTitle>The last year</SectionTitle>
          <Heatmap />
        </>
      )}
      {shown && <HabitDetail habit={shown} onClose={() => setOpen(null)} />}
      {editing && <HabitForm initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Ideas({ taken, onPick }: { taken: string[]; onPick: (h: Habit) => void }) {
  const ideas = HABIT_IDEAS.filter((x) => !taken.includes(x.name.toLowerCase()));
  if (!ideas.length) return null;
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-pencil">Or start from one of these</p>
      <div className="flex flex-wrap gap-1">
        {ideas.map((x) => (
          <button key={x.name} type="button" className={chip(false)} onClick={() => onPick(newHabit(x))}>
            {x.icon} {x.name}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- setting one up ----------

const CUES: [string, string][] = [
  ['When I wake up', 'morning'],
  ['After breakfast', 'morning'],
  ['After lunch', 'afternoon'],
  ['When I get home', 'evening'],
  ['After dinner', 'tonight'],
  ['When I get into bed', 'before_bed'],
];

export function HabitForm({ initial, onClose }: { initial: Habit; onClose: () => void }) {
  const save = useSaveHabit();
  const { habits, logs } = useHabits();
  const [d, setD] = useState<Habit>(initial);
  const set = (patch: Partial<Habit>) => setD((c) => ({ ...c, ...patch }));
  const fresh = !d.id;
  const part = asDayPart(d.remind);
  const young = habits.filter((h) => !isPaused(h) && strength(h, logs) < 0.25).length;
  const label = 'text-[15px] font-medium text-ink';
  return (
    <Sheet title={fresh ? 'New habit' : `Edit ${initial.name}`} onClose={onClose} testId="habit-form">
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (d.name.trim()) void save(d).then(onClose);
        }}
      >
        {fresh && !d.name && <Ideas taken={habits.map((h) => h.name.toLowerCase())} onPick={(h) => setD(h)} />}
        <div className="flex flex-col gap-1">
          <span className={label}>What do you want to do?</span>
          <span className="flex gap-2">
            <input className={`${input} text-center`} style={{ width: 64, flex: 'none' }} aria-label="Icon (optional)" placeholder={habitLetter(d) || '🙂'} value={d.icon} onChange={(e) => set({ icon: iconFrom(e.target.value, d.icon) })} />
            <input className={`${input} min-w-0`} placeholder="Read" aria-label="Name" value={d.name} onChange={(e) => set({ name: e.target.value })} autoFocus={fresh} />
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <span className={label}>What will it come after?</span>
          <p className={note}>Tie it to something you already do. That’s what turns it into a habit.</p>
          <input className={input} placeholder="After I brush my teeth" aria-label="Cue" value={d.cue} onChange={(e) => set({ cue: e.target.value })} />
          <div className="flex flex-wrap gap-1">
            {CUES.map(([c, p]) => (
              <button key={c} type="button" className={chip(d.cue === c)} onClick={() => set({ cue: c, remind: d.remind === null && !fresh ? null : p })}>
                {c}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className={label}>And on a bad day?</span>
          <span className={note}>A version so small you can’t say no. It keeps the habit going.</span>
          <input className={input} placeholder="One page" aria-label="Small version" value={d.small} onChange={(e) => set({ small: e.target.value })} />
        </label>

        <div className="flex flex-col gap-2">
          <span className={label}>How often?</span>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={chip(!d.perWeek && d.days.length === 7)} onClick={() => set({ perWeek: 0, days: [0, 1, 2, 3, 4, 5, 6] })}>
              Every day
            </button>
            <button type="button" className={chip(!d.perWeek && d.days.length < 7)} onClick={() => set({ perWeek: 0, days: d.days.length < 7 ? d.days : [1, 2, 3, 4, 5] })}>
              On certain days
            </button>
            <button type="button" className={chip(d.perWeek > 0)} onClick={() => set({ perWeek: d.perWeek || 3, days: [0, 1, 2, 3, 4, 5, 6] })}>
              Some days a week
            </button>
          </div>
          {d.perWeek > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <button key={n} type="button" className={chip(d.perWeek === n)} onClick={() => set({ perWeek: n })}>
                  {n}
                </button>
              ))}
              <span className={note}>times a week, any day</span>
            </div>
          ) : (
            d.days.length < 7 && (
              <div className="flex gap-0.5">
                {[1, 2, 3, 4, 5, 6, 0].map((i) => (
                  <button key={i} type="button" aria-pressed={d.days.includes(i)} aria-label={DAY_NAMES[i]} className={`grid size-11 place-items-center rounded-full text-[13px] ${d.days.includes(i) ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`} onClick={() => (d.days.includes(i) ? d.days.length > 1 && set({ days: d.days.filter((x) => x !== i) }) : set({ days: [...d.days, i] }))}>
                    {DAY_NAMES[i].slice(0, 2)}
                  </button>
                ))}
              </div>
            )
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className={label}>How do you tick it off?</span>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={chip(d.kind === 'bool')} onClick={() => set({ kind: 'bool', target: 1, step: 1 })}>
              Done or not
            </button>
            <button type="button" className={chip(d.kind === 'count')} onClick={() => set({ kind: 'count', target: d.target > 1 ? d.target : 8 })}>
              An amount
            </button>
          </div>
          {d.kind === 'count' && (
            <div className="flex flex-wrap gap-2">
              <label className={note}>
                Goal <input type="number" min={1} className={input} style={{ width: 96 }} value={d.target} onChange={(e) => set({ target: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
              <label className={note}>
                Of what <input className={input} style={{ width: 128 }} value={d.unit} placeholder="glasses" onChange={(e) => set({ unit: e.target.value })} />
              </label>
              <label className={note}>
                Each tap adds <input type="number" min={1} className={input} style={{ width: 96 }} value={d.step} onChange={(e) => set({ step: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
            </div>
          )}
        </div>

        <label className="flex flex-col gap-1">
          <span className={label}>Remind me</span>
          <span className="flex flex-wrap gap-2">
            <select className={input} style={{ width: 'auto' }} aria-label="Reminder" value={d.remind === null ? 'off' : (part ?? 'time')} onChange={(e) => set({ remind: e.target.value === 'off' ? null : e.target.value === 'time' ? '08:00' : e.target.value })}>
              <option value="off">No reminder</option>
              {DAY_PARTS.map((p) => (
                <option key={p} value={p}>
                  {PART_LABEL[p][0].toUpperCase() + PART_LABEL[p].slice(1)}
                </option>
              ))}
              <option value="time">At a set time</option>
            </select>
            {d.remind !== null && !part && <input type="time" aria-label="Reminder time" className={input} style={{ width: 'auto' }} value={d.remind} onChange={(e) => e.target.value && set({ remind: e.target.value })} />}
          </span>
          <span className={note}>Only if you haven’t done it yet.</span>
        </label>

        <label className="flex flex-col gap-1">
          <span className={label}>Why does it matter to you? (optional)</span>
          <input className={input} aria-label="Why" placeholder="So I sleep better" value={d.why} onChange={(e) => set({ why: e.target.value })} />
        </label>

        {fresh && young >= 3 && <p className={note}>You’re already getting {young} new habits going. They stick better one or two at a time, but it’s up to you.</p>}
        <div className="flex gap-2">
          <button type="submit" className={btn} disabled={!d.name.trim()}>
            {fresh ? 'Start' : 'Save'}
          </button>
          <button type="button" className={ghost} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------- one habit in full ----------

export function HabitDetail({ habit: h, onClose }: { habit: Habit; onClose: () => void }) {
  const { rt } = useApp();
  const { habits, logs } = useHabits();
  const { forgivingStreaks } = useSettings();
  const save = useSaveHabit();
  const [editing, setEditing] = useState(false);
  const v = logs.get(todayStr())?.habits[h.id];
  const st = streak(h, logs, new Date(), forgivingStreaks);
  const advice = habitAdvice(h, logs);
  const paused = isPaused(h);
  const tile = 'rounded-xl border border-rule bg-card px-2 py-3 text-center';
  return (
    <Sheet title={canDraw(h.icon) ? habitTitle(h) : h.name} onClose={onClose} testId="habit-detail">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 rounded-xl border border-rule bg-card p-4">
          <p className="text-[15px] text-ink">{[h.cue, howOften(h)].filter(Boolean).join(' · ')}</p>
          {h.why && <p className={note}>Because: {h.why}</p>}
          <Strength habit={h} logs={logs} wide />
          <p className="text-[13px] text-pencil">Most habits take about two months to settle. Missing a day here and there barely matters.</p>
        </div>
        {paused ? <p className={note}>Paused. Days off don’t count against you.</p> : isForToday(h) ? <TodayButtons habit={h} logs={logs} /> : <p className={note}>Not one of today’s habits.</p>}
        {h.kind === 'count' && !paused && (
          <label className={`${note} flex items-center gap-2`}>
            Today
            <input className={`${input} text-center`} style={{ width: 96 }} inputMode="decimal" aria-label={`${h.name} today`} value={String(typeof v === 'number' ? v : 0)} onChange={(e) => !Number.isNaN(Number(e.target.value)) && void rt.service.logHabit(h, { value: Math.max(0, Number(e.target.value)) })} />
            of {h.target} {h.unit}
          </label>
        )}
        {!paused && v !== REST && !isDone(h, v) && isForToday(h) && (
          <button type="button" className="min-h-11 self-start text-[14px] text-ink-soft underline" onClick={() => void rt.service.logHabit(h, { value: REST })}>
            Rest today (ill, travelling…)
          </button>
        )}
        {advice && <Advice key={advice.kind} habit={h} advice={advice} onEdit={() => setEditing(true)} />}
        <div className="grid grid-cols-3 gap-2">
          {[
            [String(st.current), `${st.unit}${st.current === 1 ? '' : 's'} in a row`],
            [String(st.best), 'best run'],
            [String(timesDone(h, logs)), 'times in all'],
          ].map(([n, l]) => (
            <div key={l} className={tile}>
              <p className="text-[22px] font-semibold leading-none tabular-nums text-ink">{n}</p>
              <p className="mt-1 text-[12px] text-pencil">{l}</p>
            </div>
          ))}
        </div>
        <div>
          <p className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">Last 7 days</p>
          <div className="grid grid-cols-7 gap-1">
            {lastDays(7).map((date) => {
              const state = stateSince(h, logs, startOf(h, logs), date);
              const hit = state === 'done' || state === 'small';
              return (
                <button
                  key={date}
                  type="button"
                  aria-label={`${date}: ${state}`}
                  className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg text-[12px] ${state === 'done' ? 'bg-[var(--hl)] text-ink' : state === 'small' ? 'bg-[var(--hl)]/45 text-ink' : state === 'missed' ? 'border border-rule text-ink-soft' : 'text-pencil opacity-70'}`}
                  onClick={() => void rt.service.logHabit(h, { date, value: hit ? (h.kind === 'bool' ? false : 0) : h.kind === 'bool' ? true : h.target })}
                >
                  <span>{DAY_NAMES[parseYmd(date).getDay()]}</span>
                  <span className="text-[14px]">{state === 'done' ? '✓' : state === 'small' ? '◐' : state === 'rest' ? '☾' : state === 'missed' ? '·' : '–'}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-1 text-[12px] text-pencil">Tap a day to fix it. ◐ small version · ☾ rest</p>
        </div>
        <Heatmap habit={h} />
        <div className="flex flex-wrap gap-1 border-t border-rule pt-3">
          <button type="button" className={`${ghost} border border-rule`} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button type="button" className={`${ghost} border border-rule`} onClick={() => void save(togglePause(h))}>
            {paused ? 'Carry on' : 'Pause'}
          </button>
          <button
            type="button"
            className={`${ghost} text-pen-red`}
            onClick={() => {
              if (!confirm(`Remove “${h.name}”? What you’ve logged stays in your journal files.`)) return;
              void rt.service.saveHabits(habits.filter((x) => x.id !== h.id)).then(onClose);
            }}
          >
            Remove
          </button>
        </div>
      </div>
      {editing && <HabitForm initial={h} onClose={() => setEditing(false)} />}
    </Sheet>
  );
}

// ---------- on Today, in the evening plan and in Review ----------

export function HabitRow({ pinned }: { pinned?: boolean }) {
  const { rt } = useApp();
  const { habits, logs } = useHabits();
  const { forgivingStreaks } = useSettings();
  const today = logs.get(todayStr());
  const list = habits.filter((h) => isForToday(h));
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const [open, setOpen] = useState<string | null>(null);
  const shown = habits.find((h) => h.id === open);
  if (!list.length) return null;
  return (
    <>
      <div className={`flex gap-2 overflow-x-auto px-2 py-2 ${pinned ? 'border-t border-rule bg-paper/95' : ''}`} data-testid="habit-row" aria-label="Habits">
        {list.map((h) => {
          const v = today?.habits[h.id];
          const done = settledToday(h, logs);
          const ratio = done ? 1 : h.kind === 'bool' ? 0 : Math.min(1, (typeof v === 'number' ? v : 0) / h.target);
          const week = h.perWeek ? `${weekCount(h, logs)}/${h.perWeek} this week` : '';
          const progress = v === SMALL ? 'Small version ✓' : v === REST ? 'Resting' : week || (h.kind === 'count' ? amount(h, v) : done ? 'Done ✓' : h.cue || 'Tap when done');
          const run = streakText(h, logs, forgivingStreaks);
          return (
            <button
              key={h.id}
              type="button"
              aria-pressed={done}
              aria-label={`${h.name}: ${progress}. Hold for details.`}
              className={`flex min-w-[9.5rem] max-w-[13rem] shrink-0 items-center gap-2 rounded-2xl border py-1.5 pl-1.5 pr-3 text-left ${done ? 'border-transparent bg-[var(--hl)]/40' : 'border-rule bg-card'}`}
              onClick={() => {
                if (held.current) return void (held.current = false);
                void rt.service.logHabit(h);
              }}
              onContextMenu={(e) => (e.preventDefault(), setOpen(h.id))}
              onPointerDown={() => {
                held.current = false;
                hold.current = setTimeout(() => {
                  held.current = true;
                  setOpen(h.id);
                }, 500);
              }}
              onPointerUp={() => hold.current && clearTimeout(hold.current)}
              onPointerLeave={() => hold.current && clearTimeout(hold.current)}
            >
              <span className="relative grid size-10 shrink-0 place-items-center rounded-full text-[18px]" style={{ background: ratio >= 1 ? 'var(--hl)' : `conic-gradient(var(--hl) ${ratio * 360}deg, var(--paper-2) 0)` }}>
                <span className={`grid size-8 place-items-center rounded-full ${ratio >= 1 ? '' : 'bg-card'}`}>
                  <HabitIcon habit={h} />
                </span>
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="line-clamp-2 text-[13px] font-medium leading-tight text-ink">{h.name}</span>
                <span className="truncate text-[11px] text-ink-soft">{[progress, run].filter(Boolean).join(' · ')}</span>
              </span>
            </button>
          );
        })}
      </div>
      {shown && <HabitDetail habit={shown} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Habits still open tonight, with the small version one tap away. */
export function HabitsLeft() {
  const { habits, logs } = useHabits();
  // Kept as it was when the plan opened, so a habit you tick stays put.
  const [ids] = useState(() => habits.filter((h) => isForToday(h) && !settledToday(h, logs) && !h.perWeek).map((h) => h.id));
  const list = habits.filter((h) => ids.includes(h.id));
  if (!list.length) return null;
  return (
    <div data-testid="habits-left">
      <h3 className="mt-5 text-[13px] font-semibold uppercase tracking-wide text-pencil">Habits still to do</h3>
      <ul>
        {list.map((h) => (
          <li key={h.id} className="flex min-h-14 flex-wrap items-center gap-2 border-b border-rule/70 py-1.5">
            <span className="min-w-0 flex-1 basis-32 text-[16px] text-ink">
              <HabitIcon habit={h} /> {h.name}
              {h.kind === 'count' && <span className="block text-[13px] text-pencil">{amount(h, logs.get(todayStr())?.habits[h.id])}</span>}
            </span>
            <TodayButtons habit={h} logs={logs} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Heatmap({ habit }: { habit?: Habit }) {
  const { habits, logs } = useHabits();
  const data = heatmap(habits, logs, new Date(), habit?.id);
  const weeks: { date: string; value: number }[][] = [];
  data.forEach((d, i) => {
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  });
  return (
    <svg viewBox={`0 0 ${weeks.length * 12} 84`} className="w-full" role="img" aria-label={`${habit?.name ?? 'All habits'}: last 365 days`}>
      {weeks.map((w, x) =>
        w.map((d, y) => (
          <rect key={d.date} x={x * 12} y={y * 12} width={10} height={10} rx={2} fill={d.value === 0 ? 'var(--paper-2)' : 'var(--hl)'} opacity={d.value === 0 ? 1 : 0.35 + d.value * 0.65}>
            <title>{`${d.date}: ${Math.round(d.value * 100)}%`}</title>
          </rect>
        )),
      )}
    </svg>
  );
}

/** Review: each habit's week, how settled it is and its year. */
export function HabitsOverview() {
  const { habits, logs } = useHabits();
  const { forgivingStreaks } = useSettings();
  const [open, setOpen] = useState<string | null>(null);
  const shown = habits.find((h) => h.id === open);
  if (!habits.length) return null;
  return (
    <div data-testid="habits-overview">
      <SectionTitle>Habits · last 365 days</SectionTitle>
      <div className="flex flex-col gap-4">
        {habits.map((h) => (
          <button key={h.id} type="button" className="rounded-lg text-left hover:bg-paper-2" onClick={() => setOpen(h.id)} aria-label={`${h.name}: details`}>
            <span className="mb-1 flex flex-wrap items-center gap-x-3 text-[14px] text-ink">
              <span>
                <HabitIcon habit={h} /> {h.name}
              </span>
              <Strength habit={h} logs={logs} />
              <span className="text-pencil">{streakText(h, logs, forgivingStreaks)}</span>
            </span>
            <Heatmap habit={h} />
          </button>
        ))}
      </div>
      {shown && <HabitDetail habit={shown} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ---------- settings ----------

export function HabitsSettings() {
  const { habits } = useHabits();
  const s = useSettings();
  const [editing, setEditing] = useState<Habit | null>(null);
  return (
    <div className={section} data-testid="habits-settings">
      <h3 className={h3}>Habits</h3>
      <p className={note}>On Today, tap a habit to log it and hold it to see it in full. Everything is kept in your own files: one a day in /Journals.</p>
      <Toggle on={s.forgivingStreaks} onChange={(v) => void settings.update({ forgivingStreaks: v })} label="Let one missed day go" hint="A streak only ends when you miss two in a row. Off: every scheduled day counts." />
      {habits.map((h) => (
        <div key={h.id} className="flex min-h-12 items-center gap-2 border-b border-rule">
          <span className="w-7 text-center text-[20px]">
            <HabitIcon habit={h} />
          </span>
          <span className="min-w-0 flex-1 text-[15px]">
            {h.name}
            <span className="block text-[13px] text-pencil">{[isPaused(h) ? 'Paused' : howOften(h), habitLine(h)].filter(Boolean).join(' · ')}</span>
          </span>
          <button type="button" className="min-h-11 px-2 text-[14px]" onClick={() => setEditing(h)}>
            Edit
          </button>
        </div>
      ))}
      <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => setEditing(newHabit())}>
        Add a habit
      </button>
      {editing && <HabitForm initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
