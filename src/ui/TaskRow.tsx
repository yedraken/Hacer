// One ruled line: checkbox · title + details · minutes. Swipe right = done; swipe left reveals
// Today / Tomorrow / Someday / Delete; a long swipe left = Delegate (A16). Dragging uses the grip only (A23).
import { useRef, useState, type HTMLAttributes } from 'react';
import { lengthOf, SIZE_LABEL, agoLabel, createdAt, dayAndWhen, dayFor, describeReminder, isDeepWork, isDeferred, isEvent, isQuickWin, isStarred, optimalTime, subtaskProgress, weekLabel, type DayPart, type DecayStage, type RowBit, type Task } from '../core';
import { ChipRow, StatusBadge } from './round3';
import { Checkbox } from './Checkbox';
import { AlarmClock, ArrowDown, ArrowUp, Bell, CalendarDays, ChevronDown, ChevronRight, GripVertical, Hourglass, ICON, Link2, Lock, Plus, Repeat, Star } from './icons';

const SWIPE_PX = 72;
const LONG_SWIPE_PX = 190;
const LINKED_RE = /^\[\[(.+?)\]\](?:\s+@\S+)?(?:\s*⏳)?$/;

function linkedTitleOf(text: string): string | null {
  const m = LINKED_RE.exec(text.trim());
  return m ? m[1].trim() : null;
}

export function dueLabel(due: string | null, part?: DayPart | null): { text: string; overdue: boolean } | null {
  if (!due) return null;
  const today = new Date();
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const d = new Date(`${due}T00:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  // Up past midnight: last night's "before bed" isn't late yet.
  if (diff === -1 && part && due === dayFor(part, today)) return { text: 'tonight', overdue: false };
  if (diff === 0) return { text: 'today', overdue: false };
  if (diff === 1) return { text: 'tomorrow', overdue: false };
  if (diff < 0) return { text: diff === -1 ? 'yesterday' : `${-diff} days ago`, overdue: true };
  if (diff < 7) return { text: d.toLocaleDateString(undefined, { weekday: 'short' }), overdue: false };
  return { text: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), overdue: false };
}

export interface RowActions {
  onOpen: () => void;
  onComplete: () => void | Promise<void>;
  onDelete: () => void;
  onToday?: () => void;
  onTomorrow?: () => void;
  onSomeday?: () => void;
  onDelegate?: () => void;
  onSnooze?: () => void;
  /** Hold or right-click the checkbox (S19). */
  onStatus?: (x: number, y: number) => void;
  /** Inline subtask interactions right on the main list. */
  onToggleSubtask?: (index: number) => void;
  onAddSubtask?: (text: string) => void;
  onCompleteAllSubtasks?: () => void;
  onOpenLinkedTask?: (title: string) => void;
}

interface Props extends RowActions {
  task: Task;
  selected?: boolean;
  locked?: boolean;
  showCreated?: boolean;
  order?: { n: number; onUp?: () => void; onDown?: () => void };
  /** Planner suggestion: dashed outline with ✓ keep / → not today (§5.1). */
  suggestion?: { onKeep: () => void; onSkip: () => void };
  decay?: DecayStage;
  reminderDefault?: number | null;
  /** From @hello-pangea/dnd: the grip is the only drag handle. */
  dragHandle?: HTMLAttributes<HTMLElement> | null;
  sizes?: boolean;
  /** Details you've chosen not to see in lists (Settings → Make it yours). */
  hide?: RowBit[];
  waitsFor?: string | null;
  /** Multi-select mode: tapping row or checkbox toggles selection instead of opening. */
  selectMode?: boolean;
  onToggleSelect?: (shiftKey: boolean) => void;
}

export function TaskRow(p: Props) {
  const { task, selected, locked, showCreated, order, suggestion, decay = 0, dragHandle } = p;
  const quick = isQuickWin(task);
  const deep = isDeepWork(task);
  const [striking, setStriking] = useState(false);
  const [dx, setDx] = useState(0);
  const [open, setOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [newStep, setNewStep] = useState('');
  const drag = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const holdT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shows = (b: RowBit) => !p.hide?.includes(b);
  const tod = shows('best') ? optimalTime(task) : null;
  const project = shows('project') && task.project !== 'Inbox' ? task.project : null;
  const due = dueLabel(task.due_date, task.due_time ? null : task.due_part) ?? weekLabel(task.due_week);
  const created = showCreated ? createdAt(task.id) : null;
  const prog = subtaskProgress(task);
  const remainingSteps = prog.total - prog.done;
  const remind = shows('reminder') ? describeReminder(task, p.reminderDefault ?? null) : null;
  const width = typeof window !== 'undefined' ? window.innerWidth : 400;
  const longSwipe = Math.min(LONG_SWIPE_PX, width * 0.55);

  const complete = () => {
    if (locked || striking) return;
    if (task.status === 'done') return p.onComplete();
    // If subtasks remain unfinished, expand them inline so the user can check them off (or finish all via snackbar).
    if (remainingSteps > 0) {
      setStepsOpen(true);
      p.onComplete();
      return;
    }
    setStriking(true);
    if (navigator.vibrate) navigator.vibrate(12);
    // Save immediately, even if the phone goes to sleep during the animation.
    // A refused completion must leave the row tappable.
    void Promise.resolve(p.onComplete()).finally(() => setStriking(false));
  };

  const buttons: [string, (() => void) | undefined, string][] = [
    ['Today', p.onToday, 'text-ink'],
    ['Tomorrow', p.onTomorrow, 'text-ink'],
    ['Snooze', p.onSnooze, 'text-ink'],
    ['Someday', p.onSomeday, 'text-ink'],
    ['Delete', p.onDelete, 'text-pen-red'],
  ];

  return (
    <li className={`relative list-none overflow-hidden ${suggestion ? 'my-1 rounded-lg border border-dashed border-pencil' : ''}`} data-testid="task-row" data-decay={decay || undefined} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && p.onOpen()}>
      <div className="relative overflow-hidden">
        {(dx !== 0 || open) && (
          <div aria-hidden={!open} className={`absolute inset-0 flex items-center ${dx > 0 ? 'justify-start bg-hl/40 px-4 text-hl-ink' : 'justify-end bg-paper-2'}`}>
            {dx > 0 ? (
              <span className="font-hand text-xl">{remainingSteps > 0 ? `${remainingSteps} steps left` : 'done ✓'}</span>
            ) : dx < -longSwipe ? (
              <span className="px-4 font-hand text-xl text-ink">delegate ✉</span>
            ) : (
              <span className="flex">
                {buttons.map(([label, fn, cls]) =>
                  fn ? (
                    <button
                      key={label}
                      type="button"
                      tabIndex={open ? 0 : -1}
                      className={`min-h-12 px-3 text-[14px] font-medium ${cls}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        fn();
                      }}
                    >
                      {label}
                    </button>
                  ) : null,
                )}
              </span>
            )}
          </div>
        )}
        <div
          className={`relative flex min-h-14 items-center gap-1 pr-1 ${selected ? 'bg-paper-2' : ''} ${dx || open ? 'bg-paper' : ''}`}
          style={{ transform: open ? 'translateX(-21rem)' : dx ? `translateX(${dx}px)` : undefined, touchAction: 'pan-y', transition: drag.current?.active ? 'none' : 'transform 160ms ease' }}
          onPointerDown={(e) => {
            if (e.pointerType !== 'mouse' && !(e.target as HTMLElement).closest('[data-grip]')) drag.current = { x: e.clientX, y: e.clientY, active: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const mx = e.clientX - d.x;
            if (!d.active && Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(e.clientY - d.y) * 1.5) d.active = true;
            if (d.active) setDx(open ? Math.min(0, mx - 336) : mx);
          }}
          onPointerUp={() => {
            const d = drag.current;
            drag.current = null;
            if (d?.active) {
              if (dx > SWIPE_PX && !locked) complete();
              else if (dx < -longSwipe && p.onDelegate) p.onDelegate();
              else if (dx < -SWIPE_PX) setOpen(true);
              else if (open && dx > -200) setOpen(false);
            }
            setDx(0);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDx(0);
          }}
        >
          {order && <span className="w-5 shrink-0 text-right text-[14px] tabular-nums text-pencil">{order.n}.</span>}
          {p.selectMode ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={!!selected}
              aria-label={`Select ${task.title}`}
              className="grid size-12 shrink-0 place-items-center"
              onClick={(e) => {
                e.stopPropagation();
                p.onToggleSelect?.(e.shiftKey);
              }}
            >
              <span className={`grid size-5 place-items-center rounded-full border-2 text-[12px] font-bold transition-colors ${selected ? 'border-ink bg-ink text-paper' : 'border-pencil bg-paper'}`}>
                {selected ? '✓' : ''}
              </span>
            </button>
          ) : locked ? (
            <span className="grid size-12 shrink-0 place-items-center text-pencil" title="Waits for the step before it" aria-label="Locked: do the step before first">
              <Lock {...ICON} size={16} />
            </span>
          ) : (
            <span
              className="contents"
              onContextMenu={(e) => {
                if (!p.onStatus) return;
                e.preventDefault();
                p.onStatus(e.clientX, e.clientY);
              }}
              onPointerDown={(e) => {
                if (!p.onStatus || e.pointerType === 'mouse') return;
                const { clientX, clientY } = e;
                holdT.current = setTimeout(() => {
                  if (navigator.vibrate) navigator.vibrate(15);
                  p.onStatus!(clientX, clientY);
                }, 500);
              }}
              onPointerUp={() => holdT.current && clearTimeout(holdT.current)}
              onPointerLeave={() => holdT.current && clearTimeout(holdT.current)}
            >
              {decay >= 7 && task.status !== 'done' ? (
                <span className="relative">
                  <Checkbox checked={striking} onToggle={complete} label={`Complete ${task.title}`} accent={quick} />
                  <span aria-label={`Untouched for ${decay}+ days`} className="pointer-events-none absolute -right-0.5 top-1 text-[12px] text-pen-red">
                    ⚠
                  </span>
                </span>
              ) : (
                <Checkbox checked={striking || task.status === 'done'} onToggle={complete} label={`Complete ${task.title}`} accent={quick} />
              )}
            </span>
          )}
          <button
            type="button"
            className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 text-left"
            onClick={(e) => {
              e.stopPropagation();
              if (p.selectMode || (e.shiftKey && p.onToggleSelect)) return p.onToggleSelect?.(e.shiftKey);
              if (open) setOpen(false);
              else p.onOpen();
            }}
          >
            <span className={`flex items-center gap-1.5 truncate text-[16px] leading-snug ${deep || locked || decay >= 7 || task.status === 'done' ? 'text-pencil' : 'text-ink'} ${striking ? 'strike' : task.status === 'done' ? 'line-through decoration-2' : ''}`}>
              {isStarred(task) && <Star {...ICON} size={14} className="shrink-0 fill-current text-ink" aria-label="Important" />}
              <span className="truncate">{task.title}</span>
              <StatusBadge status={task.custom_status} />
            </span>
            <span className="flex min-w-0 items-center gap-1.5 truncate text-[13px] leading-tight text-pencil">
              {project && <span className="truncate">{project}</span>}
              {isDeferred(task) && task.start_date && (
                <span className="rounded bg-paper-2 px-1 text-[11px] font-medium text-ink-soft">
                  starts {dueLabel(task.start_date)?.text ?? task.start_date}
                </span>
              )}
              {due && (
                <span className={due.overdue ? 'font-medium text-pen-red' : ''}>
                  {project ? '· ' : ''}
                  {dayAndWhen(due.text, task)}
                </span>
              )}
              {isEvent(task) && <CalendarDays {...ICON} size={13} aria-label="Event" />}
              {task.recurrence && <Repeat {...ICON} size={13} aria-label="Repeats" />}
              {task.timer && task.due_time && task.status !== 'done' && shows('reminder') && <Hourglass {...ICON} size={13} aria-label="Timer starts by itself" />}
              {tod && (
                <span title={tod === 'morning' ? 'Best in the morning' : 'Fine for the afternoon'} aria-label={tod === 'morning' ? 'Best in the morning' : 'Fine for the afternoon'}>
                  {tod === 'morning' ? '☀' : '◐'}
                </span>
              )}
              {locked && p.waitsFor && <span>· waits for {p.waitsFor}</span>}
              {due?.overdue && task.status !== 'done' && <span className="rounded bg-pen-red px-1 text-[11px] font-bold text-paper">Overdue</span>}
              {shows('links') && task.chips?.length ? <ChipRow chips={task.chips} small /> : null}
              {remind && (
                <span className="flex items-center gap-0.5">
                  {task.reminder ? <AlarmClock {...ICON} size={13} aria-hidden /> : <Bell {...ICON} size={13} aria-hidden />}
                  {remind}
                </span>
              )}
              {decay >= 14 && <span className="hl px-1 text-[12px]">{decay} days</span>}
              {created && <span data-testid="created-ago">· added {agoLabel(created)}</span>}
              {prog.total > 0 && !p.onToggleSubtask && <span data-testid="subtask-progress">· {prog.done}/{prog.total}</span>}
              {task.tags.includes('waiting') && <span>· waiting{task.assignee !== 'self' ? ` on ${task.assignee}` : ''}</span>}
            </span>
          </button>

          {prog.total > 0 && p.onToggleSubtask && (
            <button
              type="button"
              data-testid="subtask-progress"
              aria-expanded={stepsOpen}
              aria-label={`${stepsOpen ? 'Hide' : 'Show'} ${prog.total} steps (${prog.done} done)`}
              onClick={(e) => {
                e.stopPropagation();
                setStepsOpen((v) => !v);
              }}
              className={`flex min-h-9 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium tabular-nums transition-colors ${
                stepsOpen ? 'border-ink bg-ink text-paper' : remainingSteps > 0 ? 'border-rule bg-card text-ink hover:border-ink' : 'border-rule bg-paper-2 text-pencil'
              }`}
            >
              {stepsOpen ? <ChevronDown {...ICON} size={13} /> : <ChevronRight {...ICON} size={13} />}
              <span>
                {prog.done}/{prog.total}
              </span>
            </button>
          )}

          {suggestion && (
            <span className="flex shrink-0">
              <button type="button" aria-label={`Keep ${task.title} on Today`} className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2" onClick={(e) => (e.stopPropagation(), suggestion.onKeep())}>
                ✓
              </button>
              <button type="button" aria-label={`Not today: ${task.title}`} className="grid size-12 place-items-center rounded-full text-pencil hover:bg-paper-2" onClick={(e) => (e.stopPropagation(), suggestion.onSkip())}>
                →
              </button>
            </span>
          )}
          {order && (
            <span className="flex shrink-0">
              <button type="button" aria-label="Move up" disabled={!order.onUp} onClick={(e) => (e.stopPropagation(), order.onUp?.())} className="grid size-12 place-items-center text-pencil hover:text-ink disabled:opacity-20">
                <ArrowUp {...ICON} size={16} />
              </button>
              <button type="button" aria-label="Move down" disabled={!order.onDown} onClick={(e) => (e.stopPropagation(), order.onDown?.())} className="grid size-12 place-items-center text-pencil hover:text-ink disabled:opacity-20">
                <ArrowDown {...ICON} size={16} />
              </button>
            </span>
          )}
          {!suggestion && shows('minutes') && (
            <span data-testid="pill" className={`shrink-0 px-1.5 py-0.5 text-[14px] font-medium tabular-nums ${quick ? 'hl font-bold' : deep ? 'text-pencil' : 'text-ink-soft'}`}>
              {p.sizes && SIZE_LABEL[task.estimated_minutes] ? <span className="mr-1 text-[11px] text-pencil">{SIZE_LABEL[task.estimated_minutes]}</span> : null}
              {lengthOf(task)}m
            </span>
          )}
          <span className="sr-only">urgency {task.urgency_score} of 5</span>
          {task.urgency_score >= 4 && (
            <span aria-hidden className="w-3 shrink-0 text-center text-[15px] font-bold leading-none text-pen-red" title={`Urgency ${task.urgency_score}/5`}>
              {task.urgency_score === 5 ? '!!' : '!'}
            </span>
          )}
          {dragHandle !== undefined && (
            <span {...(dragHandle ?? {})} data-grip aria-label={`Reorder ${task.title}`} className="grid size-12 shrink-0 cursor-grab touch-none place-items-center text-pencil hover:text-ink" onClick={(e) => e.stopPropagation()}>
              <GripVertical {...ICON} size={18} />
            </span>
          )}
        </div>
      </div>

      {stepsOpen && prog.total > 0 && p.onToggleSubtask && (
        <div className="mb-2 ml-6 mr-2 rounded-lg border border-rule bg-card/70 px-2 py-1.5" data-testid="inline-subtasks" onClick={(e) => e.stopPropagation()}>
          <ul className="flex flex-col">
            {task.subtasks.map((st, i) => {
              const linked = linkedTitleOf(st.text);
              return (
                <li key={i} className="flex min-h-10 items-center gap-1">
                  <Checkbox small checked={st.done} onToggle={() => p.onToggleSubtask!(i)} label={`Step ${i + 1}: ${linked ?? st.text}`} />
                  {linked && p.onOpenLinkedTask ? (
                    <button
                      type="button"
                      className={`flex min-h-9 min-w-0 flex-1 items-center gap-1.5 text-left text-[14px] underline decoration-rule underline-offset-2 hover:decoration-ink ${st.done ? 'text-pencil line-through' : 'text-ink'}`}
                      onClick={() => p.onOpenLinkedTask!(linked)}
                    >
                      <Link2 {...ICON} size={13} className="shrink-0 text-pencil" />
                      <span className="truncate">{linked}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`min-h-9 min-w-0 flex-1 truncate text-left text-[14px] ${st.done ? 'text-pencil line-through' : 'text-ink'}`}
                      onClick={() => p.onToggleSubtask!(i)}
                    >
                      {st.text}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-rule/60 pt-1">
            {p.onAddSubtask && (
              <form
                className="flex min-w-36 flex-1 items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newStep.trim()) return;
                  p.onAddSubtask!(newStep.trim());
                  setNewStep('');
                }}
              >
                <Plus {...ICON} size={14} className="ml-2 shrink-0 text-pencil" />
                <input
                  className="min-h-9 min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-pencil focus:outline-none"
                  placeholder="Add a step…"
                  aria-label={`Add a step to ${task.title}`}
                  value={newStep}
                  onChange={(e) => setNewStep(e.target.value)}
                />
              </form>
            )}
            {remainingSteps > 0 && p.onCompleteAllSubtasks && (
              <button type="button" className="min-h-8 rounded-md px-2 text-[12px] font-medium text-ink-soft hover:bg-paper-2 hover:text-ink" onClick={p.onCompleteAllSubtasks}>
                Complete all
              </button>
            )}
            <button type="button" className="min-h-8 rounded-md px-2 text-[12px] text-pencil hover:bg-paper-2 hover:text-ink" onClick={p.onOpen}>
              Edit steps
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
