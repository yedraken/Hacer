// A list of task rows with Smart / My order (A23): drag the grip (touch: press and hold, then drag),
// or Alt+↑ / Alt+↓ on a focused row. Dragging in Smart mode switches the list to My order.
import { DragDropContext, Draggable, Droppable, type DropResult } from '@hello-pangea/dnd';
import { useMemo, useState } from 'react';
import { SnoozeMenu, StatusWheel } from './round3';
import { Sheet } from './kit';
import { showSnackbar } from '../app/events';
import { settings } from '../app/settings';
import { compareRank, compareTasks, decayStage, lastTouched, rankAll, rankForIndex, todayStr, tomorrowStr, type Task } from '../core';
import { useApp } from './ctx';
import { TaskRow } from './TaskRow';

export type SortMode = 'smart' | 'mine';

export function useSortMode(listKey: string): [SortMode, (m: SortMode) => void] {
  const { s } = useApp();
  const mode = s.sortModes[listKey] ?? 'smart';
  return [mode, (m) => void settings.update({ sortModes: { ...settings.get().sortModes, [listKey]: m } })];
}

export function sortTasks(tasks: Task[], mode: SortMode): Task[] {
  return [...tasks].sort(mode === 'mine' ? compareRank : compareTasks);
}

export function SortMenu({ listKey }: { listKey: string }) {
  const [mode, setMode] = useSortMode(listKey);
  return (
    <label className="flex min-h-10 items-center gap-1 text-[13px] text-pencil">
      Sort
      <select aria-label="Sort" className="min-h-10 rounded-md bg-transparent px-1 text-[14px] text-ink" value={mode} onChange={(e) => setMode(e.target.value as SortMode)}>
        <option value="smart">Smart</option>
        <option value="mine">My order</option>
      </select>
    </label>
  );
}

interface Props {
  tasks: Task[];
  /** Key for the remembered sort mode; null = fixed order, no dragging. */
  listKey: string | null;
  testId?: string;
  sequence?: { project: string };
  suggestions?: Set<string>;
  onKeep?: (t: Task) => void;
  onSkip?: (t: Task) => void;
}

export function TaskList({ tasks, listKey, testId, sequence, suggestions, onKeep, onSkip }: Props) {
  const app = useApp();
  const { rt, s, logs, locked, tasks: all } = app;
  const [wheel, setWheel] = useState<{ t: Task; x: number; y: number } | null>(null);
  const [snoozing, setSnoozing] = useState<Task | null>(null);
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t] as const)), [all]);
  const mode: SortMode = listKey ? (s.sortModes[listKey] ?? 'smart') : 'smart';
  const shown = useMemo(() => (listKey ? sortTasks(tasks, mode) : tasks), [tasks, mode, listKey]);
  const svc = rt.service;

  const move = async (from: number, to: number) => {
    if (!listKey || from === to) return;
    let list = shown;
    if (mode === 'smart' || list.some((t) => !t.rank)) {
      // First manual move: give the list as shown a key each, then switch to My order.
      const keys = rankAll(list.length);
      await svc.rankList(list.map((t) => t.path), keys);
      list = list.map((t, i) => ({ ...t, rank: keys[i] }));
      if (mode === 'smart') {
        await settings.update({ sortModes: { ...settings.get().sortModes, [listKey]: 'mine' } });
        showSnackbar({ key: 'order', message: 'Switched to your order', action: { label: 'Undo', run: () => void settings.update({ sortModes: { ...settings.get().sortModes, [listKey]: 'smart' } }) } });
      }
    }
    const moved = list[from];
    const rest = list.filter((_, i) => i !== from);
    await svc.setRank(moved.path, rankForIndex(rest, to));
  };

  const onDragEnd = (r: DropResult) => {
    if (r.destination) void move(r.source.index, r.destination.index);
  };

  const row = (t: Task, i: number, handle?: object | null) => (
    <TaskRow
      task={t}
      locked={locked.has(t.path)}
      showCreated={s.showCreatedAgo}
      decay={decayStage(t, lastTouched(logs.get(t.id) ?? []), new Date(), { locked: locked.has(t.path) })}
      reminderDefault={s.reminders.defaultBefore}
      dragHandle={listKey ? (handle as never) : undefined}
      suggestion={suggestions?.has(t.path) && onKeep && onSkip ? { onKeep: () => onKeep(t), onSkip: () => onSkip(t) } : undefined}
      order={sequence ? { n: i + 1, onUp: i > 0 ? () => void svc.moveInSequence(sequence.project, t.id, -1) : undefined, onDown: i < shown.length - 1 ? () => void svc.moveInSequence(sequence.project, t.id, 1) : undefined } : undefined}
      onOpen={() => app.openTask(t)}
      onComplete={() => void svc.setStatus(t.path, t.status === 'done' ? 'todo' : 'done')}
      onDelete={() => void svc.remove(t.path)}
      onToday={() => void svc.update(t.path, { due_date: todayStr() })}
      onTomorrow={() => void svc.update(t.path, { due_date: tomorrowStr() }, { skipTodayCheck: true })}
      onSomeday={() => void svc.toSomeday(t.path)}
      onDelegate={() => app.delegate(t)}
      onSnooze={() => setSnoozing(t)}
      onStatus={(x, y) => setWheel({ t, x, y })}
      onToggleSubtask={(idx) => void svc.toggleSubtask(t.path, idx)}
      onAddSubtask={(text) => void svc.addSubtask(t.path, text)}
      onCompleteAllSubtasks={() => void svc.setStatus(t.path, 'done', true, { completeSubtasks: true })}
      onOpenLinkedTask={(title) => {
        const hit = all.find((x) => x.path !== t.path && x.title.toLowerCase() === title.toLowerCase());
        if (hit) app.openTask(hit);
        else app.openTask(t);
      }}
      sizes={s.tshirtSizes}
      waitsFor={(t.blocked_by ?? []).map((id) => byId.get(id)).find((b) => b && b.status !== 'done')?.title ?? null}
    />
  );
  const overlays = (
    <>
      {wheel && <StatusWheel task={wheel.t} x={wheel.x} y={wheel.y} onClose={() => setWheel(null)} />}
      {snoozing && (
        <Sheet title={`Snooze “${snoozing.title}”`} onClose={() => setSnoozing(null)}>
          <p className="mb-2 text-[14px] text-ink-soft">Hidden everywhere until then, and back in your lists on time.</p>
          <SnoozeMenu task={snoozing} onDone={() => setSnoozing(null)} />
        </Sheet>
      )}
    </>
  );

  if (!listKey || sequence)
    return (
      <>
        <ul data-testid={testId} className="flex flex-col">
          {shown.map((t, i) => (
            <div key={t.path}>{row(t, i)}</div>
          ))}
        </ul>
        {overlays}
      </>
    );

  return (
    <>
    {overlays}
    <DragDropContext onDragEnd={onDragEnd}>
      <Droppable droppableId={listKey}>
        {(drop) => (
          <ul ref={drop.innerRef} {...drop.droppableProps} data-testid={testId} className="flex flex-col">
            {shown.map((t, i) => (
              <Draggable key={t.path} draggableId={t.path} index={i}>
                {(d) => (
                  <div
                    ref={d.innerRef}
                    {...d.draggableProps}
                    onKeyDown={(e) => {
                      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                      e.preventDefault();
                      const to = e.key === 'ArrowUp' ? Math.max(0, i - 1) : Math.min(shown.length - 1, i + 1);
                      void move(i, to);
                    }}
                  >
                    {row(t, i, d.dragHandleProps)}
                  </div>
                )}
              </Draggable>
            ))}
            {drop.placeholder}
          </ul>
        )}
      </Droppable>
    </DragDropContext>
    </>
  );
}
