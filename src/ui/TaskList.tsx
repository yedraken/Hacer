// A list of task rows with Smart / My order (A23): drag the grip (touch: press and hold, then drag),
// or Alt+↑ / Alt+↓ on a focused row. Dragging in Smart mode switches the list to My order.
import { DragDropContext, Draggable, Droppable, type DropResult } from '@hello-pangea/dnd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SnoozeMenu, StatusWheel } from './round3';
import { Sheet } from './kit';
import { showSnackbar } from '../app/events';
import { settings } from '../app/settings';
import { compareRank, compareTasks, decayStage, lastTouched, rankAll, rankForIndex, todayStr, tomorrowStr, type Task } from '../core';
import { useApp } from './ctx';
import { TaskRow } from './TaskRow';
import { BatchBar } from './BatchBar';

export type SortMode = 'smart' | 'mine';

const PAGE_SIZE = 80;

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
  /** Controlled multi-select toggle from parent header; Shift+click also activates selection automatically. */
  selectMode?: boolean;
  onSelectModeChange?: (on: boolean) => void;
}

export function TaskList({ tasks, listKey, testId, sequence, suggestions, onKeep, onSkip, selectMode, onSelectModeChange }: Props) {
  const app = useApp();
  const { rt, s, logs, locked, tasks: all } = app;
  const [wheel, setWheel] = useState<{ t: Task; x: number; y: number } | null>(null);
  const [snoozing, setSnoozing] = useState<Task | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const lastIdx = useRef<number | null>(null);
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t] as const)), [all]);
  const mode: SortMode = listKey ? (s.sortModes[listKey] ?? 'smart') : 'smart';
  const shown = useMemo(() => (listKey ? sortTasks(tasks, mode) : tasks), [tasks, mode, listKey]);
  const windowed = shown.length > visibleCount ? shown.slice(0, visibleCount) : shown;
  const svc = rt.service;

  const isSelecting = !!selectMode || selected.size > 0;

  useEffect(() => {
    if (selectMode === false && selected.size > 0) {
      setSelected(new Set());
      lastIdx.current = null;
    }
  }, [selectMode, selected.size]);

  // Prune paths that no longer exist in this list.
  useEffect(() => {
    if (!selected.size) return;
    const valid = new Set(shown.map((t) => t.path));
    const pruned = new Set([...selected].filter((p) => valid.has(p)));
    if (pruned.size !== selected.size) setSelected(pruned);
  }, [shown, selected]);

  const clearSelection = () => {
    setSelected(new Set());
    lastIdx.current = null;
    onSelectModeChange?.(false);
  };

  const toggleSelect = (index: number, path: string, shiftKey: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastIdx.current !== null && lastIdx.current !== index) {
        const [a, b] = [Math.min(lastIdx.current, index), Math.max(lastIdx.current, index)];
        for (let k = a; k <= b; k++) {
          if (shown[k]) next.add(shown[k].path);
        }
      } else if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
    lastIdx.current = index;
    if (!selectMode) onSelectModeChange?.(true);
  };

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
      selected={selected.has(t.path)}
      selectMode={isSelecting}
      onToggleSelect={(shiftKey) => toggleSelect(i, t.path, shiftKey)}
      locked={locked.has(t.path)}
      showCreated={s.showCreatedAgo}
      decay={decayStage(t, lastTouched(logs.get(t.id) ?? []), new Date(), { locked: locked.has(t.path) })}
      reminderDefault={s.reminders.defaultBefore}
      dragHandle={listKey && !isSelecting ? (handle as never) : undefined}
      suggestion={suggestions?.has(t.path) && onKeep && onSkip ? { onKeep: () => onKeep(t), onSkip: () => onSkip(t) } : undefined}
      order={sequence ? { n: i + 1, onUp: i > 0 ? () => void svc.moveInSequence(sequence.project, t.id, -1) : undefined, onDown: i < shown.length - 1 ? () => void svc.moveInSequence(sequence.project, t.id, 1) : undefined } : undefined}
      onOpen={() => app.openTask(t)}
      onComplete={async () => {
        try {
          await svc.setStatus(t.path, t.status === 'done' ? 'todo' : 'done');
        } catch {
          showSnackbar({ message: 'Couldn’t update this task. Please try again.' });
        }
      }}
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
      hide={s.layout.hiddenRow}
      waitsFor={(t.blocked_by ?? []).map((id) => byId.get(id)).find((b) => b && b.status !== 'done')?.title ?? null}
    />
  );

  const showMore = shown.length > visibleCount && (
    <div className="my-2 flex items-center justify-center gap-2">
      <button
        type="button"
        data-testid="show-more-tasks"
        className="min-h-10 rounded-full border border-rule bg-card px-4 text-[14px] text-ink hover:border-ink"
        onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
      >
        Show more ({shown.length - visibleCount} remaining)
      </button>
    </div>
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
      {selected.size > 0 && (
        <BatchBar
          tasks={shown}
          selected={selected}
          onSelectAll={() => setSelected(new Set(shown.map((t) => t.path)))}
          onClear={clearSelection}
        />
      )}
    </>
  );

  if (!listKey || sequence || isSelecting)
    return (
      <>
        <ul data-testid={testId} className="flex flex-col">
          {windowed.map((t, i) => (
            <div key={t.path}>{row(t, i)}</div>
          ))}
        </ul>
        {showMore}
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
              {windowed.map((t, i) => (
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
      {showMore}
    </>
  );
}

