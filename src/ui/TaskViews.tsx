import { useState, type ReactNode } from 'react';
import { clockOf, parseYmd, todayStr, weekStart, type Task } from '../core';
import { BoardView } from './BoardView';
import { useApp } from './ctx';
import { Empty, Segmented } from './kit';
import { TaskList } from './TaskList';

const modes = [['list', 'List'], ['board', 'Kanban'], ['timeline', 'Timeline']] as const;
type Mode = typeof modes[number][0];
const lastMode = new Map<string, Mode>();

export function TaskViews({ scope, tasks, children, plain }: { scope: string; tasks: Task[]; children: ReactNode; /** Just the list, no switch. */ plain?: boolean }) {
  const { rt, openTask } = useApp();
  const [mode, setMode] = useState<Mode>(() => lastMode.get(scope) ?? 'list');
  if (plain) return <>{children}</>;
  return (
    <>
      <div className="mb-3">
        <Segmented label="Task view" options={modes} value={mode} onChange={(next) => {
          lastMode.set(scope, next);
          setMode(next);
        }} />
      </div>
      {mode === 'list' ? children : mode === 'board' ? (
        <BoardView tasks={tasks} service={rt.service} onOpen={openTask} />
      ) : <Timeline tasks={tasks} />}
    </>
  );
}

function Timeline({ tasks }: { tasks: Task[] }) {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const monday = weekStart(task.due_week);
    const key = task.due_date || (monday ? todayStr(monday) + 'W' : 'unscheduled');
    const group = groups.get(key) ?? [];
    group.push(task);
    groups.set(key, group);
  }
  if (!groups.size) return <Empty>No tasks in this view.</Empty>;
  return (
    <div data-testid="timeline" className="ml-2 border-l border-rule pl-4">
      {[...groups.keys()].sort().map((key) => {
        const group = groups.get(key)!;
        group.sort((a, b) => (clockOf(a) ?? '24:00').localeCompare(clockOf(b) ?? '24:00'));
        const date = key.slice(0, 10);
        const label = key === 'unscheduled' ? 'Unscheduled' : parseYmd(date).toLocaleDateString(undefined, {
          weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
        });
        return (
          <section key={key} className="mb-5">
            <h3 className="relative py-2 text-sm font-semibold">
              <span className="absolute -left-[21px] top-3 size-[9px] rounded-full bg-ink" />
              {key.endsWith('W') ? 'Week of ' : key === todayStr() ? 'Today · ' : ''}{label} · {group.length}
            </h3>
            <TaskList tasks={group} listKey={null} />
          </section>
        );
      })}
    </div>
  );
}
