// Task details: every YAML field, notes, and sub-tasks. Changes save as you go (no Save button).
import { useEffect, useRef, useState } from 'react';
import { CATEGORIES, MINUTES, STATUSES, agoLabel, createdAt, isEvent, isOnToday, timeOf, todayStr, withTime, type SubTask, type Task } from '../core';
import { addToCalendar } from '../app/calendarActions';
import type { TaskPatch, TaskService } from '../app/taskService';
import { Checkbox } from './Checkbox';
import { CalendarPlus, ICON, Loader2, Plus, Sparkles, Target, Trash2, X } from './icons';

const STATUS_LABEL = { todo: 'To do', doing: 'Doing', done: 'Done' } as const;

function Label({ children }: { children: string }) {
  return <span className="block font-hand text-[20px] leading-none text-ink-soft">{children}</span>;
}

function Chips<T extends string | number>({ value, options, onChange, render, testid }: { value: T; options: readonly T[]; onChange: (v: T) => void; render?: (v: T) => string; testid?: string }) {
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" data-testid={testid}>
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          role="radio"
          aria-checked={o === value}
          onClick={() => onChange(o)}
          className={`min-h-12 min-w-12 rounded-full px-3 text-[15px] ${o === value ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}
        >
          {render ? render(o) : String(o)}
        </button>
      ))}
    </div>
  );
}

export function TaskSheet({ initial, service, projects, onClose, hasAi, locked }: { initial: Task; service: TaskService; projects: string[]; onClose: () => void; hasAi: boolean; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [t, setT] = useState<Task>(initial);
  const [newStep, setNewStep] = useState('');
  const [breaking, setBreaking] = useState(false);
  const created = createdAt(initial.id);
  const pathRef = useRef(initial.path);
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingText = useRef<TaskPatch>({});

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  // Saves run one after another so each builds on the last.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const save = (patch: TaskPatch) => {
    chain.current = chain.current.then(async () => {
      const next = await service.update(pathRef.current, patch);
      if (next) {
        pathRef.current = next.path;
        // The focus limit may have moved the date to the backlog.
        if (patch.due_date !== undefined && next.due_date !== patch.due_date) setT((cur) => ({ ...cur, due_date: next.due_date }));
      }
    });
    return chain.current;
  };
  const flushText = () => {
    if (textTimer.current) clearTimeout(textTimer.current);
    textTimer.current = null;
    const p = pendingText.current;
    pendingText.current = {};
    if (Object.keys(p).length) void save(p);
  };
  const setNow = (patch: TaskPatch) => {
    flushText();
    setT((cur) => ({ ...cur, ...patch }) as Task);
    void save(patch);
  };
  const setText = (patch: TaskPatch) => {
    setT((cur) => ({ ...cur, ...patch }) as Task);
    pendingText.current = { ...pendingText.current, ...patch };
    if (textTimer.current) clearTimeout(textTimer.current);
    textTimer.current = setTimeout(flushText, 500);
  };
  const setSubtasks = (subtasks: SubTask[]) => setNow({ subtasks });

  // Spec §7: AI breakdown appends "- [ ]" steps to this file.
  const breakDown = async () => {
    flushText();
    setBreaking(true);
    await chain.current;
    const subtasks = await service.breakdown(pathRef.current);
    setBreaking(false);
    if (subtasks) setT((cur) => ({ ...cur, subtasks }));
  };
  const big = t.estimated_minutes >= 60;

  const addStep = () => {
    const text = newStep.trim();
    if (!text) return;
    setSubtasks([...t.subtasks, { text, done: false }]);
    setNewStep('');
  };

  const field = 'w-full rounded-lg border border-rule bg-card px-3 text-[16px] text-ink focus:border-ink focus:outline-none';

  return (
    <dialog
      ref={ref}
      onClose={() => {
        flushText();
        onClose();
      }}
      data-testid="task-sheet"
      className="m-0 mt-auto h-[92dvh] w-full max-w-none rounded-t-2xl border border-rule bg-paper p-0 text-left text-ink shadow-2xl backdrop:bg-black/40 md:m-auto md:h-auto md:max-h-[90dvh] md:w-[min(40rem,94vw)] md:rounded-2xl"
    >
      <div className="paper flex h-full flex-col overflow-y-auto">
        <div className="flex items-start gap-1 px-4 pt-3">
          <Checkbox checked={t.status === 'done'} label="Done" onToggle={() => setNow({ status: t.status === 'done' ? 'todo' : 'done' })} />
          <textarea
            aria-label="Title"
            rows={1}
            className="mt-2 min-h-12 flex-1 resize-none bg-transparent text-[22px] font-medium leading-tight text-ink focus:outline-none"
            value={t.title}
            onChange={(e) => setText({ title: e.target.value.replace(/\n/g, ' ') })}
          />
          <button type="button" aria-label="Close" className="grid size-12 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-paper-2" onClick={() => ref.current?.close()}>
            <X {...ICON} />
          </button>
        </div>

        <div className="flex flex-col gap-5 px-4 pb-8 pt-2 md:pl-16">
          <p className="-mt-1 text-[13px] text-pencil" data-testid="sheet-meta">
            {t.project}
            {created && ` · added ${agoLabel(created)}`}
            {locked && ' · waits for the step before it'}
          </p>
          {(big || hasAi) && (
            <button
              type="button"
              data-testid="breakdown"
              disabled={breaking}
              onClick={() => void breakDown()}
              className={`flex min-h-12 items-center gap-2 self-start rounded-full px-4 text-[15px] ${big ? 'bg-ink text-paper' : 'border border-rule text-ink hover:bg-paper-2'} disabled:opacity-60`}
            >
              {breaking ? <Loader2 {...ICON} size={18} className="animate-spin" /> : <Sparkles {...ICON} size={18} />}
              {breaking ? 'Breaking it down…' : big ? 'Feels big? Break it down' : 'Break it down'}
            </button>
          )}
          <div>
            <Label>Steps</Label>
            <ul data-testid="subtasks" className="mt-1">
              {t.subtasks.map((s, i) => (
                <li key={i} className="group flex min-h-12 items-center gap-1">
                  <Checkbox small checked={s.done} label={s.text} onToggle={() => setSubtasks(t.subtasks.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} />
                  <input
                    aria-label={`Step ${i + 1}`}
                    className={`min-h-12 flex-1 bg-transparent text-[16px] focus:outline-none ${s.done ? 'text-pencil line-through' : 'text-ink'}`}
                    value={s.text}
                    onChange={(e) => {
                      const subtasks = t.subtasks.map((x, j) => (j === i ? { ...x, text: e.target.value } : x));
                      setText({ subtasks });
                    }}
                  />
                  <button type="button" aria-label={`Remove step ${s.text}`} className="grid size-12 place-items-center text-pencil opacity-60 hover:opacity-100" onClick={() => setSubtasks(t.subtasks.filter((_, j) => j !== i))}>
                    <X {...ICON} size={16} />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="flex min-h-12 items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                addStep();
              }}
            >
              <span className="grid size-12 place-items-center text-pencil">
                <Plus {...ICON} size={18} />
              </span>
              <input data-testid="add-step" aria-label="Add a step" placeholder="Add a step, press Enter" className="min-h-12 flex-1 bg-transparent text-[16px] text-ink placeholder:text-pencil focus:outline-none" value={newStep} onChange={(e) => setNewStep(e.target.value)} />
            </form>
          </div>

          <label>
            <Label>Notes</Label>
            <textarea
              data-testid="notes"
              rows={4}
              className="mt-1 w-full resize-y bg-transparent text-[16px] leading-[48px] text-ink placeholder:text-pencil focus:outline-none"
              placeholder="Details, links, anything…"
              value={withTime(t.notes, null)}
              onChange={(e) => setText({ notes: withTime(e.target.value, timeOf(t)) })}
            />
          </label>

          <div>
            <Label>Time</Label>
            <Chips testid="minutes" value={t.estimated_minutes} options={MINUTES} render={(m) => `${m}m`} onChange={(m) => setNow({ estimated_minutes: m })} />
          </div>
          <div>
            <Label>Status</Label>
            <Chips value={t.status} options={STATUSES} render={(s) => STATUS_LABEL[s]} onChange={(s) => setNow({ status: s })} />
          </div>
          <div>
            <Label>Category</Label>
            <Chips value={t.category} options={CATEGORIES} onChange={(c) => setNow({ category: c })} />
          </div>
          <div>
            <Label>Urgency</Label>
            <Chips value={t.urgency_score} options={[1, 2, 3, 4, 5] as const} onChange={(u) => setNow({ urgency_score: u })} />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Label>Due</Label>
              <div className="mt-1 flex gap-2">
                <input type="date" aria-label="Due date" className={`${field} min-h-12`} value={t.due_date ?? ''} onChange={(e) => setNow({ due_date: e.target.value || null })} />
                <input
                  type="time"
                  aria-label="Time"
                  data-testid="time"
                  className={`${field} min-h-12 w-32 shrink-0`}
                  value={timeOf(t) ?? ''}
                  onChange={(e) => setNow({ notes: withTime(withTime(t.notes, null), e.target.value || null) })}
                />
                {!isOnToday(t) && t.status !== 'done' && (
                  <button
                    type="button"
                    data-testid="do-today"
                    className="flex min-h-12 shrink-0 items-center gap-1 rounded-lg border border-rule px-3 text-[14px] text-ink hover:bg-paper-2"
                    onClick={async () => {
                      flushText();
                      await chain.current;
                      if (await service.addToToday(pathRef.current)) setT((cur) => ({ ...cur, due_date: todayStr() }));
                    }}
                  >
                    <Target {...ICON} size={16} /> Today
                  </button>
                )}
              </div>
            </div>
            <label>
              <Label>Project</Label>
              <input list="projects" className={`${field} mt-1 min-h-12`} defaultValue={t.project} onBlur={(e) => e.target.value.trim() && e.target.value !== t.project && setNow({ project: e.target.value.trim() })} />
              <datalist id="projects">
                {projects.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </label>
            <label>
              <Label>Tags</Label>
              <input
                className={`${field} mt-1 min-h-12`}
                placeholder="finance, @dave"
                defaultValue={t.tags.join(', ')}
                onBlur={(e) => setNow({ tags: e.target.value.split(',').map((x) => x.trim().replace(/^#/, '')).filter(Boolean) })}
              />
            </label>
            <label>
              <Label>Assignee</Label>
              <input className={`${field} mt-1 min-h-12`} value={t.assignee} onChange={(e) => setText({ assignee: e.target.value || 'self' })} />
            </label>
          </div>

          <button
            type="button"
            data-testid="add-to-calendar"
            className="flex min-h-12 items-center gap-2 self-start rounded-lg border border-rule px-4 text-[15px] text-ink hover:bg-paper-2"
            onClick={async () => {
              flushText();
              await chain.current;
              if (await addToCalendar(service, pathRef.current)) setT((cur) => ({ ...cur, tags: [...new Set([...cur.tags, 'event'])], due_date: cur.due_date ?? todayStr() }));
            }}
          >
            <CalendarPlus {...ICON} size={18} /> {isEvent(t) ? 'Add to calendar again' : 'Add to calendar'}
          </button>
          <button
            type="button"
            className="flex min-h-12 items-center gap-2 self-start rounded-lg px-3 text-[15px] text-pen-red hover:bg-paper-2"
            onClick={() => {
              flushText();
              void chain.current.then(() => service.remove(pathRef.current));
              ref.current?.close();
            }}
          >
            <Trash2 {...ICON} size={18} /> Delete task
          </button>
          <p className="text-[12px] text-pencil">Saved to {pathRef.current}</p>
        </div>
      </div>
    </dialog>
  );
}
