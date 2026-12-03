import { useMemo, useState } from 'react';
import { MINUTES, listView, parseQuickAdd, sequenceOf, type ProjectMeta, type Task } from '../core';
import type { TaskService } from '../app/taskService';
import type { Capture } from '../storage/repo';
import { ICON, Loader2, X } from './icons';
import { TaskRow } from './TaskRow';

function Heading({ children, count }: { children: string; count?: number }) {
  return (
    <h2 className="flex h-12 items-end gap-2 pb-1 pl-1 font-hand text-[26px] leading-none text-ink">
      {children}
      {count !== undefined && <span className="font-sans text-[13px] text-pencil">{count}</span>}
    </h2>
  );
}

function Waiting({ captures, service, hasAi }: { captures: Capture[]; service: TaskService; hasAi: boolean }) {
  if (!captures.length) return null;
  return (
    <section data-testid="waiting" className="mb-6">
      <Heading count={captures.length}>Waiting to be sorted</Heading>
      <p className="px-1 pb-2 text-[13px] text-pencil">
        {hasAi ? 'These will be sorted when you are back online.' : 'Add an AI key in Settings to sort these automatically, or pick a time yourself.'}
      </p>
      <ul>
        {captures.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-2 pl-1">
            <span className="flex min-h-12 min-w-0 basis-full items-center gap-2 sm:basis-auto sm:flex-1">
              <Loader2 {...ICON} size={16} className={`shrink-0 text-pencil ${hasAi ? 'motion-safe:animate-spin' : ''}`} />
              <span className="min-w-0 flex-1 truncate text-[16px] text-ink">{parseQuickAdd(c.raw).title}</span>
            </span>
            <span className="-ml-2 flex items-center sm:ml-0">
              {MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="min-h-12 min-w-12 rounded-full font-hand text-[19px] text-ink-soft hover:bg-paper-2"
                  aria-label={`${m} minutes`}
                  onClick={() => void service.triageManually(c, m, m <= 5 ? 'Admin' : 'Work')}
                >
                  {m}m
                </button>
              ))}
              <button type="button" aria-label="Discard" className="grid size-12 place-items-center rounded-full text-pencil hover:bg-paper-2" onClick={() => void service.discardCapture(c.id)}>
                <X {...ICON} size={18} />
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface ListProps {
  tasks: Task[];
  captures: Capture[];
  service: TaskService;
  hasAi: boolean;
  onOpen: (t: Task) => void;
  locked: Set<string>;
  showCreated: boolean;
  /** Set when one sequential project is shown: tasks appear in their required order. */
  sequence?: { project: string; meta: ProjectMeta };
}

export function ListView({ tasks, captures, service, hasAi, onOpen, locked, showCreated, sequence }: ListProps) {
  const { quick, rest } = useMemo(() => listView(tasks), [tasks]);
  const ordered = useMemo(() => (sequence ? sequenceOf(tasks.filter((t) => t.status !== 'done'), sequence.meta) : []), [tasks, sequence]);
  const done = useMemo(() => tasks.filter((t) => t.status === 'done'), [tasks]);
  const [showDone, setShowDone] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const order = sequence ? ordered : [...quick, ...rest];
  const selected = order.find((t) => t.path === sel) ?? null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return;
    const i = selected ? order.indexOf(selected) : -1;
    const go = (d: number) => {
      e.preventDefault();
      const n = order[Math.max(0, Math.min(order.length - 1, i + d))];
      if (n) setSel(n.path);
    };
    if (e.key === 'ArrowDown' || e.key === 'j') return go(1);
    if (e.key === 'ArrowUp' || e.key === 'k') return go(-1);
    if (!selected) return;
    if (e.key === ' ' && !locked.has(selected.path)) return e.preventDefault(), void service.setStatus(selected.path, 'done');
    if (e.key === 'Delete' || e.key === 'Backspace') return e.preventDefault(), void service.remove(selected.path);
    if (e.key === 'Enter') return e.preventDefault(), onOpen(selected);
  };

  const row = (t: Task, i?: number) => (
    <TaskRow
      key={t.path}
      task={t}
      locked={locked.has(t.path)}
      showCreated={showCreated}
      order={
        sequence && i !== undefined
          ? {
              n: i + 1,
              onUp: i > 0 ? () => void service.moveInSequence(sequence.project, t.id, -1) : undefined,
              onDown: i < ordered.length - 1 ? () => void service.moveInSequence(sequence.project, t.id, 1) : undefined,
            }
          : undefined
      }
      selected={t.path === sel}
      onOpen={() => onOpen(t)}
      onComplete={() => void service.setStatus(t.path, 'done')}
      onDelete={() => void service.remove(t.path)}
    />
  );

  return (
    <div tabIndex={0} onKeyDown={onKeyDown} className="focus:outline-none" aria-label="Task list">
      <Waiting captures={captures} service={service} hasAi={hasAi} />
      {sequence ? (
        <section data-testid="section-sequence">
          <Heading count={ordered.length}>In order</Heading>
          <p className="px-1 pb-1 text-[13px] text-pencil">Sequential project: each task unlocks when the one before it is done.</p>
          {ordered.length ? <ul>{ordered.map((t, i) => row(t, i))}</ul> : <p className="flex h-12 items-center pl-1 text-[15px] text-pencil">All done.</p>}
        </section>
      ) : (
        <>
      <section data-testid="section-quick">
        <Heading count={quick.length}>Quick wins</Heading>
        {quick.length ? <ul>{quick.map((t) => row(t))}</ul> : <p className="flex h-12 items-center pl-1 text-[15px] text-pencil">Nothing under 5 minutes. Add one below.</p>}
      </section>
      {rest.length > 0 && (
        <section data-testid="section-rest" className="mt-6">
          <Heading count={rest.length}>Everything else</Heading>
          <ul>{rest.map((t) => row(t))}</ul>
        </section>
      )}
        </>
      )}
      {done.length > 0 && (
        <section className="mt-6">
          <button type="button" className="flex h-12 items-end pb-1 pl-1 font-hand text-[22px] text-pencil underline decoration-rule underline-offset-4" onClick={() => setShowDone((s) => !s)}>
            {showDone ? 'Hide' : 'Show'} done ({done.length})
          </button>
          {showDone && (
            <ul>
              {done.map((t) => (
                <li key={t.path} className="flex min-h-12 items-center gap-2 pl-1 text-pencil">
                  <button type="button" className="min-h-12 flex-1 truncate text-left line-through decoration-ink/60" onClick={() => onOpen(t)}>
                    {t.title}
                  </button>
                  <button type="button" className="min-h-12 px-3 font-hand text-[19px] hover:text-ink" onClick={() => void service.setStatus(t.path, 'todo')}>
                    undo
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
