// "Undo later": every recent change on this device, newest first, each with its own Undo.
import { useEffect, useReducer } from 'react';
import { describeEntry, undoHistory, type UndoEntry } from '../app/undoHistory';
import { showSnackbar } from '../app/events';
import { useApp } from './ctx';
import { Sheet, ghost, note } from './kit';

export function useUndoHistory(): UndoEntry[] {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => undoHistory.subscribe(bump), []);
  return undoHistory.entries();
}

const when = (t: number) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

export async function undoEntry(svc: { undoAction: (id: string) => Promise<{ ok: boolean; changedSince: number }> }, e: UndoEntry): Promise<void> {
  const label = describeEntry(e);
  const r = await svc.undoAction(e.id);
  if (r.ok) showSnackbar({ key: 'undo-later', message: `Undone: ${label}${r.changedSince ? ' (it had changed since; the earlier version is back)' : ''}` });
}

/** The list, for Settings and the sheet. */
export function UndoHistoryList() {
  const { rt } = useApp();
  const entries = useUndoHistory().filter((e) => !e.undoOf);
  if (!entries.length) return <p className={note}>Nothing yet. Changes you make on this device show up here, and any of them can be undone later.</p>;
  return (
    <ul className="flex flex-col" data-testid="undo-history">
      {entries.map((e) => (
        <li key={e.id} className="flex min-h-12 items-center gap-3 border-b border-rule py-1.5">
          <span className="w-20 shrink-0 text-[12px] text-pencil">{when(e.t)}</span>
          <span className={`min-w-0 flex-1 truncate text-[15px] ${e.undone ? 'text-pencil line-through' : 'text-ink'}`} title={e.items.map((i) => i.path).join('\n')}>
            {describeEntry(e)}
          </span>
          {e.undone ? (
            <span className="shrink-0 text-[13px] text-pencil">Undone</span>
          ) : (
            <button type="button" className={`${ghost} shrink-0 border border-rule`} onClick={() => void undoEntry(rt.service, e)}>
              Undo
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function UndoHistorySheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="Undo history" onClose={onClose} testId="undo-sheet">
      <p className={`${note} mb-2`}>The last 100 changes made on this device. Undo any of them, even old ones. Ctrl + Z undoes the latest.</p>
      <UndoHistoryList />
    </Sheet>
  );
}
