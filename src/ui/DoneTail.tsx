// Done tasks kept in their list, crossed out (Settings → Today: "Keep done tasks visible").
import { settings } from '../app/settings';
import { TaskList } from './TaskList';
import { useApp } from './ctx';
import { useSettings } from './hooks';
import { doneFor } from './doneStay';
import type { Task } from '../core';

export function DoneTail({ belongs }: { belongs: (t: Task) => boolean }) {
  const { allTasks, logs } = useApp();
  const s = useSettings();
  const done = doneFor(allTasks, logs, s, belongs);
  if (!done.length) return null;
  return (
    <div className="mt-1" data-testid="done-tail">
      <TaskList tasks={done} listKey={null} />
      {s.doneStay === 'keep' && (
        <button type="button" className="mt-1 min-h-10 rounded-lg px-2 text-[13px] text-pencil hover:bg-paper-2" onClick={() => void settings.update({ doneClearedAt: Date.now() })}>
          Clear {done.length} completed
        </button>
      )}
    </div>
  );
}
