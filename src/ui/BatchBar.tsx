// Multi-select batch action bar: edit dates, weeks, @lists, categories, projects, status, or delete many tasks at once (with Undo).
import { useEffect, useState } from 'react';
import { showSnackbar } from '../app/events';
import { CATEGORIES, contextKey, contextTag, contextsInUse, currentWeek, projectsOf, todayStr, tomorrowStr, type Task } from '../core';
import { useApp } from './ctx';
import { ICON, X } from './icons';

interface Props {
  tasks: Task[];
  selected: Set<string>;
  onSelectAll: () => void;
  onClear: () => void;
}

export function BatchBar({ tasks, selected, onSelectAll, onClear }: Props) {
  const { rt, s, tasks: allTasks, metas } = useApp();
  const [busy, setBusy] = useState(false);
  const picked = tasks.filter((t) => selected.has(t.path));
  useEffect(() => {
    if (!picked.length) return;
    document.documentElement.dataset.batchActive = '1';
    return () => {
      delete document.documentElement.dataset.batchActive;
    };
  }, [picked.length]);
  if (!picked.length) return null;

  const categories = s.categories?.length ? s.categories : [...CATEGORIES];
  const projects = ['Inbox', ...projectsOf(allTasks, Object.keys(metas)).filter((p) => p !== 'Inbox')];
  const contexts = [...new Set([...s.contexts.map((c) => c.name), ...contextsInUse(allTasks).map((u) => u.name)])];

  const runBatch = async (label: string, fn: (t: Task) => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      const before = new Map<string, string | null>();
      for (const t of picked) before.set(t.path, await rt.service.readRaw(t.path));
      const beforePaths = await rt.service.livePaths();
      for (const t of picked) await fn(t);
      const afterPaths = await rt.service.livePaths();
      const created = [...afterPaths].filter((p) => !beforePaths.has(p));
      const n = picked.length;
      onClear();
      showSnackbar({
        key: `batch-${Date.now()}`,
        message: `${label} (${n} task${n === 1 ? '' : 's'})`,
        action: {
          label: 'Undo',
          run: async () => {
            for (const p of created) await rt.service.writeRaw(p, null);
            for (const [path, content] of before) await rt.service.writeRaw(path, content);
          },
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const pill = 'min-h-9 shrink-0 rounded-full border border-rule bg-paper px-2.5 text-[13px] font-medium text-ink hover:border-ink disabled:opacity-40';

  return (
    <div
      data-testid="batch-bar"
      role="region"
      aria-label="Batch actions"
      className="fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 rounded-2xl border border-rule bg-card/95 p-2.5 shadow-xl backdrop-blur md:bottom-5 md:left-1/2 md:right-auto md:w-[min(46rem,94vw)] md:-translate-x-1/2"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[14px] font-semibold text-ink">
          {picked.length} selected
        </span>
        <div className="flex items-center gap-1">
          {picked.length < tasks.length && (
            <button type="button" className="min-h-9 rounded-full px-2.5 text-[13px] text-ink underline hover:bg-paper-2" onClick={onSelectAll}>
              Select all ({tasks.length})
            </button>
          )}
          <button type="button" aria-label="Exit selection" className="grid size-9 place-items-center rounded-full text-pencil hover:bg-paper-2" onClick={onClear}>
            <X {...ICON} size={16} />
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          className={pill}
          onClick={() => void runBatch('Moved to Today', (t) => rt.service.update(t.path, { due_date: todayStr(), due_week: null, ...(t.start_date && t.start_date > todayStr() ? { start_date: null } : {}) }, { skipTodayCheck: true }).then(() => {}))}
        >
          Today
        </button>
        <button
          type="button"
          disabled={busy}
          className={pill}
          onClick={() => void runBatch('Moved to This week', (t) => rt.service.update(t.path, { due_date: null, due_time: null, due_week: currentWeek() }, { skipTodayCheck: true }).then(() => {}))}
        >
          This week
        </button>
        <button
          type="button"
          disabled={busy}
          className={pill}
          onClick={() => void runBatch('Moved to Tomorrow', (t) => rt.service.update(t.path, { due_date: tomorrowStr(), due_week: null }, { skipTodayCheck: true }).then(() => {}))}
        >
          Tomorrow
        </button>
        {contexts.length > 0 && (
          <select
            aria-label="Add @list to selected"
            disabled={busy}
            defaultValue=""
            className="min-h-9 max-w-36 rounded-full border border-rule bg-paper px-2.5 text-[13px] text-ink"
            onChange={(e) => {
              const name = e.target.value;
              e.target.value = '';
              if (!name) return;
              const tag = contextTag(name);
              void runBatch(`Tagged @${contextKey(name)}`, (t) => rt.service.update(t.path, { tags: [...new Set([...t.tags, tag])] }, { skipTodayCheck: true }).then(() => {}));
            }}
          >
            <option value="">+ @list…</option>
            {contexts.map((c) => (
              <option key={c} value={c}>
                @{c}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Set category for selected"
          disabled={busy}
          defaultValue=""
          className="min-h-9 max-w-36 rounded-full border border-rule bg-paper px-2.5 text-[13px] text-ink"
          onChange={(e) => {
            const category = e.target.value;
            e.target.value = '';
            if (!category) return;
            void runBatch(`Set category to ${category}`, (t) => rt.service.update(t.path, { category }, { skipTodayCheck: true }).then(() => {}));
          }}
        >
          <option value="">Category…</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label="Move selected to project"
          disabled={busy}
          defaultValue=""
          className="min-h-9 max-w-36 rounded-full border border-rule bg-paper px-2.5 text-[13px] text-ink"
          onChange={(e) => {
            const project = e.target.value;
            e.target.value = '';
            if (!project) return;
            void runBatch(`Moved to ${project}`, (t) => rt.service.update(t.path, { project }, { skipTodayCheck: true }).then(() => {}));
          }}
        >
          <option value="">Move to…</option>
          {projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy}
          className="min-h-9 shrink-0 rounded-full bg-ink px-3 text-[13px] font-medium text-paper disabled:opacity-40"
          onClick={() => void runBatch('Completed', (t) => rt.service.setStatus(t.path, 'done', false).then(() => {}))}
        >
          Done
        </button>
        <button
          type="button"
          disabled={busy}
          className="min-h-9 shrink-0 rounded-full border border-pen-red/40 bg-paper px-3 text-[13px] font-medium text-pen-red hover:bg-pen-red/10 disabled:opacity-40"
          onClick={() => void runBatch('Deleted', (t) => rt.service.remove(t.path, false))}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
