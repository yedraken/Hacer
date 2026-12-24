// Long-term goals: a tab on a project. Why, milestones, a dated log, an optional number and a linked habit.
import { useState, type ReactNode } from 'react';
import { showSnackbar } from '../app/events';
import { DEFAULT_META, addEntry, addMilestone, editMilestones, goalPace, goalProgress, goalSummary, isMoney, itemsFromText, newGoal, parseAmount, parseYmd, removeEntry, setMilestone, todayStr, withUnit, type Goal, type GoalEntry } from '../core';
import { useApp } from './ctx';
import { LinkedHabit, useHabits } from './Habits';
import { ICON, Plus, X } from './icons';
import { Empty, Ring, SectionTitle, Sheet, btn, chip, ghost, input, note } from './kit';

const dayOf = (at: string) => {
  const d = at.slice(0, 10);
  return parseYmd(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.slice(0, 4) === todayStr().slice(0, 4) ? {} : { year: 'numeric' }) });
};

export function GoalTab({ project, goal, by }: { project: string; goal: Goal | null; by: string | null }) {
  const { service } = useApp().rt;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  if (!goal)
    return (
      <>
        <Empty action={{ label: 'Make this a goal', onClick: () => setEditing(true) }}>For something you’re in for the long run. Add why you’re doing it, a few milestones and a log, and a number to reach if there is one.</Empty>
        {editing && <EditGoal project={project} goal={null} by={by} onClose={() => setEditing(false)} />}
      </>
    );
  const log = [...goal.log].reverse();
  const progress = goalProgress(goal);
  const doneOn = (m: string) => goal.log.find((e) => e.milestone?.toLowerCase() === m.toLowerCase())?.at;
  const remove = async (e: GoalEntry) => {
    await service.changeGoal(project, (g) => removeEntry(g, e));
    showSnackbar({ key: `log-${e.at}`, message: 'Removed from the log', action: { label: 'Undo', run: () => void service.changeGoal(project, (g) => ({ ...g, log: [...g.log, e].sort((a, b) => (a.at < b.at ? -1 : 1)) })) } });
  };
  return (
    <div className="flex flex-col gap-3" data-testid="goal">
      <div className="flex items-start gap-4">
        {progress !== null && <Ring value={progress} size={64} />}
        <div className="min-w-0 flex-1">
          <p className="text-[20px] font-semibold leading-tight text-ink">{goalSummary(goal)}</p>
          {goal.target ? <p className="mt-1 text-[14px] text-ink-soft">{goalPace(goal, by)}</p> : by && <p className="mt-1 text-[14px] text-ink-soft">By {dayOf(by)}</p>}
          {goal.why && <p className="mt-1 break-words text-[15px] text-ink-soft">“{goal.why}”</p>}
          {goal.started && <p className="mt-1 text-[13px] text-pencil">Since {dayOf(goal.started)}</p>}
        </div>
        <button type="button" className={`${ghost} shrink-0`} onClick={() => setEditing(true)}>
          Edit
        </button>
      </div>

      <LogForm project={project} goal={goal} />

      {goal.habit && <LinkedHabit id={goal.habit} />}

      <div>
        <SectionTitle>Milestones</SectionTitle>
        <ul>
          {goal.milestones.map((m) => (
            <li key={m.text}>
              <label className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-rule/70">
                <input type="checkbox" className="size-5 shrink-0 accent-[var(--ink)]" checked={m.done} onChange={() => void service.changeGoal(project, (g) => setMilestone(g, m.text, !m.done))} />
                <span className={`min-w-0 flex-1 break-words text-[16px] ${m.done ? 'text-pencil' : 'text-ink'}`}>{m.text}</span>
                {m.done && doneOn(m.text) && <span className="shrink-0 text-[13px] text-pencil">{dayOf(doneOn(m.text)!)}</span>}
              </label>
            </li>
          ))}
        </ul>
        <form
          className="flex items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void service.changeGoal(project, (g) => addMilestone(g, text));
            setText('');
          }}
        >
          <Plus {...ICON} size={18} className="mr-3 text-pencil" />
          <input className="min-h-12 min-w-0 flex-1 bg-transparent text-[16px] text-ink placeholder:text-pencil focus:outline-none" aria-label="New milestone" placeholder="Add a milestone" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
        </form>
      </div>

      <div>
        <SectionTitle>Log</SectionTitle>
        {log.length ? (
          <ul data-testid="goal-log">
            {(all ? log : log.slice(0, 20)).map((e) => (
              <li key={`${e.at} ${e.amount} ${e.note}`} className="flex min-h-12 items-center gap-3 border-b border-rule/70">
                <span className="w-16 shrink-0 text-[13px] text-pencil">{dayOf(e.at)}</span>
                <span className="min-w-0 flex-1 break-words py-2 text-[15px] text-ink">
                  {e.milestone !== undefined ? `🏁 ${e.milestone}` : [e.amount !== null ? <b key="n">{`${e.amount > 0 ? '+' : ''}${withUnit(e.amount, isMoney(goal.unit) ? goal.unit : '')}`}</b> : null, e.amount !== null && e.note ? ' · ' : null, e.note]}
                </span>
                {e.milestone === undefined && (
                  <button type="button" aria-label={`Remove from the log: ${e.note || withUnit(e.amount ?? 0, goal.unit)}`} className="grid size-11 shrink-0 place-items-center rounded-full text-pencil hover:text-pen-red" onClick={() => void remove(e)}>
                    <X {...ICON} size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className={note}>Nothing yet. A line now and then is enough: what you tried, what clicked.</p>
        )}
        {log.length > 20 && !all && (
          <button type="button" className={ghost} onClick={() => setAll(true)}>
            Show all {log.length}
          </button>
        )}
      </div>
      {editing && <EditGoal project={project} goal={goal} by={by} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** One line for the log, with an amount if the goal has a number. Also used in the weekly review. */
export function LogForm({ project, goal }: { project: string; goal: Goal }) {
  const { service } = useApp().rt;
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const n = amount.trim() ? parseAmount(amount) : null;
  const bad = !!amount.trim() && n === null;
  const add = (a: number | null, line: string) => void service.changeGoal(project, (g) => addEntry(g, { amount: a, note: line }));
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (bad || (!n && !text.trim())) return;
        add(n, text);
        setAmount('');
        setText('');
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {goal.target !== null && (
          <>
            {!isMoney(goal.unit) && (
              <button type="button" className={chip(false)} aria-label={`Add 1 to ${project}`} onClick={() => add(1, '')}>
                +1
              </button>
            )}
            <input className={input} style={{ width: 104 }} inputMode="decimal" aria-label={`Amount for ${project}`} aria-invalid={bad} placeholder={isMoney(goal.unit) ? `${goal.unit} amount` : 'Amount'} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </>
        )}
        <input className={`${input} flex-1 basis-40`} style={{ width: 'auto' }} aria-label={`Log for ${project}`} placeholder={goal.target !== null ? 'Note (optional)' : 'What happened?'} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className={btn} disabled={bad || (!n && !text.trim())}>
          Log
        </button>
      </div>
      {bad && (
        <p role="alert" className="text-[14px] text-pen-red">
          That amount isn’t a number. Try 3, 12.50 or -20.
        </p>
      )}
    </form>
  );
}

interface Draft {
  name: string;
  why: string;
  counts: boolean;
  target: string;
  unit: string;
  by: string;
  habit: string;
  milestones: string;
}
const draftOf = (g: Goal | null, by: string | null): Draft => ({ name: '', why: g?.why ?? '', counts: !!g?.target, target: g?.target ? String(g.target) : '', unit: g?.unit ?? '', by: by ?? '', habit: g?.habit ?? '', milestones: g?.milestones.map((m) => m.text).join('\n') ?? '' });

function GoalForm({ title, start, named, save, onClose, onDelete, children }: { title: string; start: Draft; named: boolean; save: (d: Draft, target: number | null) => Promise<string | null>; onClose: () => void; onDelete?: () => void; children?: ReactNode }) {
  const { habits } = useHabits();
  const [d, setD] = useState(start);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => (setD((x) => ({ ...x, ...p })), setError(''));
  const leave = () => (JSON.stringify(d) === JSON.stringify(start) || confirm('Leave without saving your changes?')) && onClose();
  return (
    <Sheet title={title} onClose={leave} testId="goal-form">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || (named && !d.name.trim())) return;
          const target = d.counts ? parseAmount(d.target) : null;
          if (d.counts && (!target || target < 0)) return setError('Add the number you want to reach, like 20 or 1,000.');
          setBusy(true);
          const problem = await save(d, target).finally(() => setBusy(false));
          if (problem) setError(problem);
        }}
      >
        {named && (
          <label className={note}>
            What’s the goal?
            <input className={`${input} mt-1`} value={d.name} maxLength={40} placeholder="Learn guitar" onChange={(e) => set({ name: e.target.value })} autoFocus />
          </label>
        )}
        {children}
        <label className={note}>
          Why (optional)
          <input className={`${input} mt-1`} value={d.why} maxLength={200} placeholder="To play for my friends" onChange={(e) => set({ why: e.target.value })} />
        </label>
        <div role="radiogroup" aria-label="Kind of goal" className="flex flex-wrap gap-1">
          <button type="button" role="radio" aria-checked={!d.counts} className={chip(!d.counts)} onClick={() => set({ counts: false })}>
            Open-ended
          </button>
          <button type="button" role="radio" aria-checked={d.counts} className={chip(d.counts)} onClick={() => set({ counts: true })}>
            A number to reach
          </button>
        </div>
        {d.counts && (
          <div className="flex gap-2">
            <label className={`${note} flex-1`}>
              Number
              <input className={`${input} mt-1`} inputMode="decimal" value={d.target} placeholder="20" onChange={(e) => set({ target: e.target.value })} />
            </label>
            <label className={`${note} flex-1`}>
              Of what
              <input className={`${input} mt-1`} value={d.unit} maxLength={20} placeholder="books, km, £" onChange={(e) => set({ unit: e.target.value })} />
            </label>
          </div>
        )}
        <label className={note}>
          Milestones, one per line (optional)
          <textarea className={`${input} mt-1 min-h-28 py-2 leading-relaxed`} value={d.milestones} placeholder={'Learn three chords\nPlay one full song'} onChange={(e) => set({ milestones: e.target.value })} />
        </label>
        <label className={note}>
          By when (optional)
          <input type="date" className={`${input} mt-1`} value={d.by} onChange={(e) => set({ by: e.target.value })} />
        </label>
        {habits.length > 0 && (
          <label className={note}>
            Habit that goes with it (optional)
            <select className={`${input} mt-1`} value={habits.some((h) => h.id === d.habit) ? d.habit : ''} onChange={(e) => set({ habit: e.target.value })}>
              <option value="">None</option>
              {habits.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p role="alert" className="text-[14px] text-pen-red">
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <button type="submit" className={btn} disabled={busy || (named && !d.name.trim())}>
            Save
          </button>
          {onDelete && (
            <button type="button" className={`${ghost} text-pen-red`} onClick={onDelete}>
              Remove goal
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

const fields = (d: Draft, target: number | null) => ({ why: d.why.replace(/\s+/g, ' ').trim(), target, unit: target ? d.unit.trim() : '', habit: d.habit || null });

export function NewGoal({ onClose }: { onClose: () => void }) {
  const app = useApp();
  return (
    <GoalForm
      title="New goal"
      named
      start={draftOf(null, null)}
      onClose={onClose}
      save={async (d, target) => {
        const p = await app.rt.service.createGoal(d.name, editMilestones(newGoal(fields(d, target)), itemsFromText(d.milestones)), d.by || null);
        if (!p) return 'You already have a goal with that name, or it can’t be used. Try another.';
        onClose();
        app.openProject(p);
        return null;
      }}
    />
  );
}

function EditGoal({ project, goal, by, onClose }: { project: string; goal: Goal | null; by: string | null; onClose: () => void }) {
  const { rt, metas } = useApp();
  const [start] = useState(() => draftOf(goal, by));
  return (
    <GoalForm
      title={goal ? 'Edit goal' : `Goal for ${project}`}
      named={false}
      start={start}
      onClose={onClose}
      onDelete={goal ? () => void rt.service.removeGoal(project).then(onClose) : undefined}
      save={async (d, target) => {
        // Only what you changed here, so something that arrived from another device meanwhile stays.
        const listed = d.milestones !== start.milestones;
        await rt.service.changeGoal(project, (g) => ({ ...(listed ? editMilestones(g, itemsFromText(d.milestones)) : g), ...fields(d, target) }));
        if (d.by !== start.by) await rt.service.writeMeta(project, { ...(metas[project] ?? DEFAULT_META), goal_date: d.by || null });
        onClose();
        return null;
      }}
    />
  );
}
