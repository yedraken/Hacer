// First-run tour (§9.2): five short steps that use your own input. Skippable; replaces Sandbox.
import { useState } from 'react';
import { btn, ghost, note } from './kit';

const STEPS = [
  { title: 'Type a real task with a date', body: 'Tap + and try “Call the dentist tomorrow at 10am”. Hacer understands dates, times, #tags, +Project and “every Monday”.', action: 'add' },
  { title: 'Or hold + to talk', body: 'Press and hold the + button and say the task. Let go when you’re done.', action: null },
  { title: 'Tick off a Quick Win', body: 'Five-minute tasks are highlighted. Swipe right on a task to finish it; swipe left for Today, Tomorrow, Someday or Delete.', action: 'today' },
  { title: 'Projects and boards', body: 'Open Projects to see progress, notes and a board view for each project.', action: 'projects' },
  { title: 'Pick your focus limit', body: 'Today holds as many tasks as your focus limit (Settings → Today & digest). Hacer fills it for you each morning.', action: null },
] as const;

export function Tour({ onClose, onAdd, onTab }: { onClose: () => void; onAdd: () => void; onTab: (t: 'today' | 'projects') => void }) {
  const [i, setI] = useState(0);
  const s = STEPS[i];
  return (
    <div className="fixed inset-x-3 bottom-24 z-50 rounded-xl border border-rule bg-card p-4 shadow-2xl md:inset-x-auto md:right-6 md:w-96" role="dialog" aria-label="Tour" data-testid="tour">
      <p className={note}>
        {i + 1} of {STEPS.length}
      </p>
      <h2 className="text-[18px] font-semibold text-ink">{s.title}</h2>
      <p className="mt-1 text-[15px] leading-relaxed text-ink-soft">{s.body}</p>
      <div className="mt-3 flex gap-2">
        {s.action === 'add' && (
          <button type="button" className={btn} onClick={onAdd}>
            Try it
          </button>
        )}
        <button
          type="button"
          className={s.action === 'add' ? ghost : btn}
          onClick={() => {
            if (s.action === 'today' || s.action === 'projects') onTab(s.action);
            if (i < STEPS.length - 1) setI(i + 1);
            else onClose();
          }}
        >
          {i < STEPS.length - 1 ? 'Next' : 'Done'}
        </button>
        <button type="button" className={`${ghost} ml-auto`} onClick={onClose}>
          Skip
        </button>
      </div>
    </div>
  );
}
