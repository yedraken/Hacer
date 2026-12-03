import { useState } from 'react';
import { CalendarDays, Columns3, FolderPlus, ICON, List, Target } from './icons';

export type ViewName = 'today' | 'list' | 'board' | 'calendar';

const VIEWS: { id: ViewName; label: string; Icon: typeof List }[] = [
  { id: 'today', label: 'Today', Icon: Target },
  { id: 'list', label: 'List', Icon: List },
  { id: 'board', label: 'Board', Icon: Columns3 },
  { id: 'calendar', label: 'Calendar', Icon: CalendarDays },
];

export function ViewTabs({ view, onChange }: { view: ViewName; onChange: (v: ViewName) => void }) {
  return (
    <nav className="-mx-4 flex gap-0.5 overflow-x-auto px-4" aria-label="Views" role="tablist">
      {VIEWS.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={view === id}
          data-testid={`view-${id}`}
          onClick={() => onChange(id)}
          className={`flex min-h-12 shrink-0 items-center gap-1.5 px-2.5 font-hand text-[22px] ${view === id ? 'pen-underline text-ink' : 'text-pencil hover:text-ink'}`}
        >
          <Icon {...ICON} size={18} /> {label}
        </button>
      ))}
    </nav>
  );
}

/** Folders are projects. "All" shows every folder. */
export function ProjectBar({ projects, current, onChange, onCreate }: { projects: string[]; current: string; onChange: (p: string) => void; onCreate: (p: string) => void }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  return (
    <div className="-mx-4 flex items-center gap-1 overflow-x-auto px-4" role="tablist" aria-label="Projects" data-testid="projects">
      {['All', ...projects].map((p) => (
        <button
          key={p}
          type="button"
          role="tab"
          aria-selected={current === p}
          onClick={() => onChange(p)}
          className={`min-h-12 shrink-0 rounded-full px-4 text-[15px] ${current === p ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}
        >
          {p}
        </button>
      ))}
      {adding ? (
        <form
          className="flex shrink-0 items-center"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) onCreate(name.trim());
            setName('');
            setAdding(false);
          }}
        >
          <input autoFocus aria-label="New project name" className="min-h-12 w-40 rounded-full border border-rule bg-card px-4 text-[15px] text-ink focus:outline-none" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => !name && setAdding(false)} placeholder="Project name" />
        </form>
      ) : (
        <button type="button" aria-label="New project" className="grid size-12 shrink-0 place-items-center rounded-full text-pencil hover:bg-paper-2" onClick={() => setAdding(true)}>
          <FolderPlus {...ICON} size={18} />
        </button>
      )}
    </div>
  );
}

/** Spec §8: a project is Parallel (all tasks available) or Sequential (in order). */
export function FlowToggle({ flow, onChange }: { flow: 'parallel' | 'sequential'; onChange: (f: 'parallel' | 'sequential') => void }) {
  return (
    <div className="flex items-center gap-1 text-[14px]" role="radiogroup" aria-label="Project flow" data-testid="flow">
      <span className="pr-1 text-pencil">Tasks are</span>
      {(['parallel', 'sequential'] as const).map((f) => (
        <button key={f} type="button" role="radio" aria-checked={flow === f} onClick={() => onChange(f)} className={`min-h-12 rounded-full px-3 ${flow === f ? 'bg-paper-2 font-medium text-ink' : 'text-ink-soft hover:bg-paper-2'}`}>
          {f === 'parallel' ? 'in any order' : 'one after another'}
        </button>
      ))}
    </div>
  );
}
