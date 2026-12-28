// Kanban board (spec §4): columns are the `status` key. Dropping a card rewrites the file's YAML
// and the change syncs.
import { DragDropContext, Draggable, Droppable, type DropResult } from '@hello-pangea/dnd';
import { useMemo } from 'react';
import { lengthOf, STATUSES, boardColumns, isDeepWork, isQuickWin, weekLabel, type Status, type Task } from '../core';
import type { TaskService } from '../app/taskService';
import { dueLabel } from './TaskRow';

const LABEL: Record<Status, string> = { todo: 'To do', doing: 'Doing', done: 'Done' };

export function BoardView({ tasks, service, onOpen }: { tasks: Task[]; service: TaskService; onOpen: (t: Task) => void }) {
  const cols = useMemo(() => boardColumns(tasks), [tasks]);

  const onDragEnd = (r: DropResult) => {
    if (!r.destination) return;
    const to = r.destination.droppableId as Status;
    if (to !== r.source.droppableId) void service.setStatus(r.draggableId, to, false);
  };

  return (
    <DragDropContext onDragEnd={onDragEnd}>
      <div className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 md:mx-0 md:grid md:grid-cols-3 md:overflow-visible md:px-0" data-testid="board">
        {STATUSES.map((s) => (
          <Droppable droppableId={s} key={s}>
            {(drop, snap) => (
              <section
                ref={drop.innerRef}
                {...drop.droppableProps}
                data-testid={`col-${s}`}
                className={`flex min-h-64 w-[82vw] max-w-sm shrink-0 snap-start flex-col gap-2 rounded-xl border border-rule p-2 md:w-auto md:max-w-none ${snap.isDraggingOver ? 'bg-paper-2' : 'bg-paper/60'}`}
              >
                <h2 className="flex h-12 items-end gap-2 px-1 pb-1 font-hand text-[26px] leading-none text-ink">
                  {LABEL[s]} <span className="font-sans text-[13px] text-pencil">{cols[s].length}</span>
                </h2>
                {cols[s].map((t, i) => (
                  <Draggable draggableId={t.path} index={i} key={t.path}>
                    {(drag, ds) => (
                      <article
                        ref={drag.innerRef}
                        {...drag.draggableProps}
                        {...drag.dragHandleProps}
                        data-testid="card"
                        onClick={() => onOpen(t)}
                        className={`min-h-12 cursor-grab rounded-lg border border-rule bg-card px-3 py-2 shadow-[0_1px_0_var(--rule),0_2px_6px_-3px_rgba(0,0,0,0.25)] ${ds.isDragging ? 'rotate-1' : ''} ${
                          s === 'done' ? 'opacity-70' : ''
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <span className={`min-w-0 flex-1 text-[15px] leading-snug ${isDeepWork(t) ? 'text-pencil' : 'text-ink'} ${s === 'done' ? 'line-through' : ''}`}>{t.title}</span>
                          <span className={`shrink-0 px-1.5 font-hand text-[19px] leading-tight ${isQuickWin(t) ? 'hl font-bold' : 'text-ink-soft'}`}>{lengthOf(t)}m</span>
                        </div>
                        <p className="mt-1 text-[12px] text-pencil">
                          {t.category}
                          {(t.due_date || t.due_week) && ` · ${(dueLabel(t.due_date) ?? weekLabel(t.due_week))?.text}`}
                          {t.subtasks.length > 0 && ` · ${t.subtasks.filter((x) => x.done).length}/${t.subtasks.length}`}
                        </p>
                      </article>
                    )}
                  </Draggable>
                ))}
                {drop.placeholder}
              </section>
            )}
          </Droppable>
        ))}
      </div>
    </DragDropContext>
  );
}
