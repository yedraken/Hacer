import { useRef, useState } from 'react';
import { agoLabel, createdAt, isDeepWork, isEvent, isQuickWin, subtaskProgress, timeOf, type Task } from '../core';
import { Checkbox } from './Checkbox';
import { ArrowDown, ArrowUp, CalendarDays, ICON, Lock } from './icons';

const SWIPE_PX = 80;

export function dueLabel(due: string | null): { text: string; overdue: boolean } | null {
  if (!due) return null;
  const today = new Date();
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const d = new Date(`${due}T00:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  if (diff === 0) return { text: 'today', overdue: false };
  if (diff === 1) return { text: 'tomorrow', overdue: false };
  if (diff < 0) return { text: diff === -1 ? 'yesterday' : `${-diff} days ago`, overdue: true };
  if (diff < 7) return { text: d.toLocaleDateString(undefined, { weekday: 'short' }), overdue: false };
  return { text: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), overdue: false };
}

interface Props {
  task: Task;
  selected?: boolean;
  onOpen: () => void;
  onSelect?: () => void;
  onComplete: () => void;
  onDelete: () => void;
  /** Sequential project: waits for the task before it. */
  locked?: boolean;
  showCreated?: boolean;
  /** Sequential project ordering controls. */
  order?: { n: number; onUp?: () => void; onDown?: () => void };
}

/** One ruled line: checkbox · title + details · time. Everything centred on one axis. */
export function TaskRow({ task, selected, onOpen, onSelect, onComplete, onDelete, locked, showCreated, order }: Props) {
  const quick = isQuickWin(task);
  const deep = isDeepWork(task);
  const [striking, setStriking] = useState(false);
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const due = dueLabel(task.due_date);
  const prog = subtaskProgress(task);
  const created = showCreated ? createdAt(task.id) : null;

  const complete = () => {
    if (striking) return;
    setStriking(true);
    setTimeout(onComplete, 380); // let the pen stroke finish
  };

  return (
    <li
      data-testid="task-row"
      data-selected={selected || undefined}
      data-quick={quick || undefined}
      className="relative"
      onClick={() => (onSelect ? onSelect() : onOpen())}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
    >
      {dx !== 0 && (
        <div aria-hidden className={`absolute inset-0 flex items-center px-4 font-hand text-xl ${dx > 0 ? 'justify-start text-hl-ink' : 'justify-end text-pen-red'}`}>
          {dx > 0 ? 'done ✓' : 'delete ✗'}
        </div>
      )}
      <div
        className={`relative flex min-h-12 items-center gap-2 pr-1 ${selected ? 'bg-paper-2' : ''} ${dx ? 'bg-paper' : ''}`}
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, touchAction: 'pan-y' }}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') drag.current = { x: e.clientX, y: e.clientY, active: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const mx = e.clientX - d.x;
          if (!d.active && Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(e.clientY - d.y)) d.active = true;
          if (d.active) setDx(mx);
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (d?.active) {
            if (dx > SWIPE_PX && !locked) complete();
            else if (dx < -SWIPE_PX) onDelete();
          }
          setDx(0);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDx(0);
        }}
      >
        {order && <span className="w-5 shrink-0 text-right font-hand text-[19px] text-pencil">{order.n}.</span>}
        {locked ? (
          <span className="-m-1 grid size-12 shrink-0 place-items-center text-pencil" title="Waits for the step before it" aria-label="Locked: do the step before first">
            <Lock {...ICON} size={16} />
          </span>
        ) : (
          <Checkbox checked={striking || task.status === 'done'} onToggle={complete} label={`Complete ${task.title}`} accent={quick} />
        )}
        <button type="button" className="flex min-h-12 min-w-0 flex-1 flex-col justify-center gap-0.5 text-left" onClick={(e) => (e.stopPropagation(), onOpen())}>
          <span className={`truncate text-[16px] leading-snug ${deep || locked ? 'text-pencil' : 'text-ink'} ${striking ? 'strike' : ''}`}>{task.title}</span>
          <span className="flex min-w-0 items-center gap-2 truncate text-[13px] leading-tight text-pencil">
            <span>{task.category}</span>
            {due && (
              <span className={due.overdue ? 'font-medium text-pen-red' : ''}>
                · {due.text}
                {timeOf(task) && ` ${timeOf(task)}`}
              </span>
            )}
            {isEvent(task) && <CalendarDays {...ICON} size={13} aria-label="In your calendar" />}
            {created && <span data-testid="created-ago">· added {agoLabel(created)}</span>}
            {prog.total > 0 && (
              <span data-testid="subtask-progress">
                · {prog.done}/{prog.total}
              </span>
            )}
            {task.tags.filter((t) => t !== 'event').slice(0, 3).map((t) => (
              <span key={t} className="truncate">
                {t.startsWith('@') ? t : `#${t}`}
              </span>
            ))}
          </span>
        </button>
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
        <span data-testid="pill" className={`ml-auto shrink-0 px-2 py-0.5 font-hand text-[20px] leading-none tabular-nums ${quick ? 'hl font-bold' : deep ? 'text-pencil' : 'text-ink-soft'}`}>
          {task.estimated_minutes}m
        </span>
        <span className="sr-only">urgency {task.urgency_score} of 5</span>
        <span aria-hidden className="flex w-3 shrink-0 flex-col items-center gap-0.5" title={`Urgency ${task.urgency_score}/5`}>
          {task.urgency_score >= 4 && <span className="font-hand text-[18px] font-bold leading-none text-pen-red">{task.urgency_score === 5 ? '!!' : '!'}</span>}
        </span>
      </div>
    </li>
  );
}
