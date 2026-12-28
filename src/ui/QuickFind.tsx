// Quick Find: start typing anywhere (desktop), or press Ctrl+K / the search button. Results update on
// every keystroke from an in-memory index. Type # or @ for an app-wide tag filter.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { type Screen, areaOf, buildIndex, fold, goalSummary, goalsFromFiles, projectsOf, isNoteFile, matchSavedView, quickFind, toNote, weekLabel, type SavedView, type Task } from '../core';
import { showSnackbar } from '../app/events';
import { settings } from '../app/settings';
import { tasksFromFiles } from '../app/taskService';
import { useApp } from './ctx';
import { ICON, Search, X } from './icons';
import { dueLabel } from './TaskRow';
import { pushBack } from './backStack';

const STARTER_FILTERS: { label: string; query: string }[] = [
  { label: 'Low energy · ≤15m', query: 'energy:low <=15m' },
  { label: 'This week', query: 'in:week' },
  { label: 'Waiting on', query: 'in:waiting' },
  { label: 'Deferred', query: 'in:deferred' },
  { label: 'Overdue', query: 'in:overdue' },
];

type Tab = Screen;
interface Item {
  key: string;
  render: (active: boolean) => ReactNode;
  run: () => void;
}

const PLACES: { label: string; tab?: Tab; settings?: string; words: string }[] = [
  { label: 'Today', tab: 'today', words: 'today focus' },
  { label: 'Inbox', tab: 'inbox', words: 'inbox unsorted planned important waiting someday later blocked matrix' },
  { label: 'Calendar', tab: 'calendar', words: 'calendar week month schedule timeline timer day plan' },
  { label: 'Projects', tab: 'projects', words: 'projects folders notes goals hobby tracker progress' },
  { label: 'Review', tab: 'review', words: 'review insights stats charts graphs habits weekly' },
  { label: 'Settings › Sync & encryption', settings: 'sync', words: 'settings sync dropbox google drive encryption' },
  { label: 'Settings › Sorting & AI', settings: 'ai', words: 'settings ai keys api deepseek openai sorting' },
  { label: 'Habits', tab: 'habits', words: 'habits streak routine good habits track' },
  { label: 'Settings › Habits', settings: 'habits', words: 'settings habits' },
  { label: 'Settings › Reminders', settings: 'reminders', words: 'settings reminders alarm notifications' },
  { label: 'Undo history', settings: 'history', words: 'undo history recent changes revert mistake' },
  { label: 'Settings › Help & setups', settings: 'help', words: 'settings help guide setups presets' },
  { label: 'Settings › Make it yours', settings: 'customise', words: 'settings customise customize layout workflow hide show simple screens fields order' },
  { label: 'Settings › Import, export & reset', settings: 'data', words: 'settings import export csv spreadsheet excel todoist backup reset' },
];

/** Bold the parts of `text` that match the query words. */
function Marked({ text, tokens }: { text: string; tokens: string[] }) {
  if (!tokens.length) return <>{text}</>;
  const low = fold(text);
  const marks: [number, number][] = [];
  for (const k of tokens) {
    let i = low.indexOf(k);
    while (i >= 0 && k) {
      marks.push([i, i + k.length]);
      i = low.indexOf(k, i + k.length);
    }
  }
  if (!marks.length) return <>{text}</>;
  marks.sort((a, b) => a[0] - b[0]);
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, b] of marks) {
    if (a < at) continue;
    if (a > at) out.push(text.slice(at, a));
    out.push(
      <mark key={a} className="rounded-sm bg-[var(--hl)] px-0.5 text-ink">
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

const tagText = (t: string) => (t.startsWith('@') ? t : `#${t}`);

export function QuickFind({ initial = '', onClose, onTab, onSettings }: { initial?: string; onClose: () => void; onTab: (t: Tab) => void; onSettings: (group: string) => void }) {
  const { files, metas, tasks: openTasks, s, openTask, openProject, openNote } = useApp();
  const [q, setQ] = useState(initial);
  const [tag, setTag] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => pushBack(onClose), [onClose]);
  useEffect(() => {
    // The box handles its own Escape (clear, then close). This is for when a filter or result has the focus.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && (e.preventDefault(), onClose());
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  useEffect(() => {
    const el = input.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // Done tasks in the archive are searchable too.
  const goals = useMemo(() => goalsFromFiles(files), [files]);
  const index = useMemo(() => {
    const notes = files.filter((f) => !f.deleted && isNoteFile(f.path, f.content)).map((f) => toNote(f.path, f.content));
    const tasks = tasksFromFiles(files, (p) => p.toLowerCase().endsWith('.md') && ['inbox', 'project', 'legacy', 'archive', 'incubator'].includes(areaOf(p)));
    // Projects with no tasks yet, and goals by what's written in them.
    const projects = projectsOf([], [...Object.keys(metas), ...Object.keys(goals)]).filter((p) => p !== 'Inbox');
    return buildIndex(tasks, notes, projects.map((name) => ({ name, text: goals[name] ? [goals[name].why, ...goals[name].milestones.map((m) => m.text), ...goals[name].log.map((e) => e.note)].join(' \n ') : '' })));
  }, [files, metas, goals]);
  const res = useMemo(() => quickFind(index, q, { tag }), [index, q, tag]);
  const tokens = useMemo(() => fold(q.replace(/(?:^|\s)[#@]\S*$/, '')).split(/\s+/).filter(Boolean), [q]);
  const places = useMemo(() => (tokens.length && !tag ? PLACES.filter((p) => tokens.every((k) => fold(`${p.label} ${p.words}`).includes(k))).slice(0, 3) : []), [tokens, tag]);
  const savedViews = s.savedViews ?? [];

  const saveCurrentView = async () => {
    const name = viewName.trim().slice(0, 50);
    if (!name || (!q.trim() && !tag)) return;
    const next: SavedView = {
      id: `sv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      query: q.trim(),
      tag: tag ?? null,
      pinned: true,
    };
    await settings.update({ savedViews: [...savedViews, next] });
    setSaving(false);
    setViewName('');
    showSnackbar({ key: `sv-${next.id}`, message: `Pinned Smart View “${name}” to Today` });
  };

  const removeSavedView = async (id: string) => {
    const prev = savedViews;
    await settings.update({ savedViews: savedViews.filter((v) => v.id !== id) });
    showSnackbar({
      key: `rm-sv-${id}`,
      message: 'Removed Smart View',
      action: { label: 'Undo', run: () => void settings.update({ savedViews: prev }) },
    });
  };

  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const pickTag = (t: string) => {
    setTag(t);
    setQ((v) => v.replace(/(?:^|\s)[#@]\S*$/, '').trim());
    setActive(0);
    input.current?.focus();
  };

  const taskRow = (t: Task, snippet: string | null) => (active: boolean) => {
    const due = (t.due_date ? dueLabel(t.due_date) : weekLabel(t.due_week))?.text ?? null;
    return (
      <span className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 ${active ? 'bg-paper-2' : ''}`}>
        <span className={`mt-1 size-4 shrink-0 rounded border-2 ${t.status === 'done' ? 'border-pencil bg-pencil' : 'border-ink'}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[15px] ${t.status === 'done' ? 'text-pencil line-through' : 'text-ink'}`}>
            <Marked text={t.title} tokens={tokens} />
          </span>
          <span className="block truncate text-[12px] text-pencil">
            {[t.project !== 'Inbox' ? t.project : 'Inbox', due, ...t.tags.slice(0, 3).map(tagText)].filter(Boolean).join(' · ')}
          </span>
          {snippet && (
            <span className="block truncate text-[12px] text-ink-soft">
              <Marked text={snippet} tokens={tokens} />
            </span>
          )}
        </span>
      </span>
    );
  };

  const groups: { title: string; items: Item[] }[] = [];
  if (res.tags.length && !tag)
    groups.push({
      title: res.tagQuery !== null ? 'Filter by tag' : 'Tags',
      items: res.tags.map((t) => ({
        key: `tag-${t.tag}`,
        run: () => pickTag(t.tag),
        render: (a) => (
          <span className={`flex items-center gap-2 rounded-lg px-3 py-2 ${a ? 'bg-paper-2' : ''}`}>
            <span className="rounded-full bg-[var(--hl)] px-2 py-0.5 text-[14px] font-medium text-ink">{tagText(t.tag)}</span>
            <span className="text-[13px] text-pencil">
              {t.count} open · show everything tagged
            </span>
          </span>
        ),
      })),
    });
  if (places.length)
    groups.push({
      title: 'Go to',
      items: places.map((p) => ({
        key: `place-${p.label}`,
        run: go(() => (p.tab ? onTab(p.tab) : onSettings(p.settings!))),
        render: (a) => <span className={`block rounded-lg px-3 py-2 text-[15px] text-ink ${a ? 'bg-paper-2' : ''}`}>{p.label}</span>,
      })),
    });
  if (res.projects.length)
    groups.push({
      title: 'Projects',
      items: res.projects.map((p) => ({
        key: `proj-${p.name}`,
        run: go(() => openProject(p.name)),
        render: (a) => (
          <span className={`flex items-center justify-between rounded-lg px-3 py-2 ${a ? 'bg-paper-2' : ''}`}>
            <span className="text-[15px] text-ink">
              <Marked text={p.name} tokens={tokens} />
            </span>
            <span className="shrink-0 text-[13px] text-pencil">{goals[p.name] ? `Goal · ${goalSummary(goals[p.name])}` : `${p.count} open`}</span>
          </span>
        ),
      })),
    });
  if (res.open.length) groups.push({ title: tag ? `Open · ${res.open.length}` : 'Tasks', items: res.open.map((h) => ({ key: h.task.path, run: go(() => openTask(h.task)), render: taskRow(h.task, h.snippet) })) });
  if (res.notes.length)
    groups.push({
      title: 'Notes',
      items: res.notes.map((n) => ({
        key: n.path,
        run: go(() => openNote(n.path)),
        render: (a) => (
          <span className={`block rounded-lg px-3 py-2 ${a ? 'bg-paper-2' : ''}`}>
            <span className="block text-[15px] text-ink">
              <Marked text={n.title} tokens={tokens} />
            </span>
            <span className="block text-[12px] text-pencil">Note · {n.project}</span>
          </span>
        ),
      })),
    });
  if (res.done.length) groups.push({ title: 'Completed', items: res.done.map((h) => ({ key: h.task.path, run: go(() => openTask(h.task)), render: taskRow(h.task, h.snippet) })) });
  const flat = groups.flatMap((g) => g.items);
  const cur = Math.min(active, Math.max(0, flat.length - 1));
  useEffect(() => {
    list.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const empty = !q.trim() && !tag;
  let n = -1;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Quick Find" data-testid="quick-find">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="absolute inset-0 flex flex-col bg-paper md:inset-x-auto md:left-1/2 md:top-[10vh] md:bottom-auto md:max-h-[72vh] md:w-[min(40rem,94vw)] md:-translate-x-1/2 md:rounded-2xl md:border md:border-rule md:shadow-2xl" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="flex min-h-14 items-center gap-2 border-b border-rule px-3">
          <Search {...ICON} className="shrink-0 text-pencil" />
          {tag && (
            <button type="button" className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--hl)] px-2 py-0.5 text-[14px] font-medium text-ink" onClick={() => setTag(null)} aria-label={`Remove filter ${tagText(tag)}`}>
              {tagText(tag)} <X {...ICON} size={14} />
            </button>
          )}
          <input
            ref={input}
            data-testid="quick-find-input"
            aria-label="Search everything"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="min-h-12 min-w-0 flex-1 bg-transparent text-[17px] text-ink placeholder:text-pencil focus:outline-none"
            placeholder={tag ? 'Narrow it down…' : 'Search tasks, energy:low <=15m, #tags…'}
            value={q}
            onChange={(e) => (setQ(e.target.value), setActive(0))}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((i) => Math.min(flat.length - 1, i + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((i) => Math.max(0, i - 1)));
              else if (e.key === 'Enter') (e.preventDefault(), flat[cur]?.run());
              else if (e.key === 'Escape') (e.preventDefault(), q || tag ? (setQ(''), setTag(null)) : onClose());
              else if (e.key === 'Backspace' && !q && tag) setTag(null);
            }}
          />
          {!empty && !saving && (
            <button
              type="button"
              data-testid="save-smart-view-btn"
              className="min-h-9 shrink-0 rounded-full border border-rule bg-card px-2.5 text-[13px] font-medium text-ink hover:border-ink"
              onClick={() => {
                setViewName(q.trim() || (tag ? tagText(tag) : ''));
                setSaving(true);
              }}
            >
              Pin view
            </button>
          )}
          <button type="button" aria-label="Close search" className="grid size-11 shrink-0 place-items-center rounded-full text-pencil hover:bg-paper-2" onClick={onClose}>
            <X {...ICON} />
          </button>
        </div>
        {saving && (
          <form
            className="flex flex-wrap items-center gap-2 border-b border-rule bg-card/70 px-3 py-2"
            data-testid="save-smart-view-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveCurrentView();
            }}
          >
            <input
              aria-label="Smart view name"
              className="min-h-10 min-w-0 flex-1 rounded-lg border border-rule bg-paper px-3 text-[15px] text-ink focus:border-ink focus:outline-none"
              placeholder="Name this Smart View…"
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
              autoFocus
            />
            <button type="submit" disabled={!viewName.trim()} className="min-h-10 rounded-lg bg-ink px-3 text-[14px] font-medium text-paper disabled:opacity-40">
              Save
            </button>
            <button type="button" className="min-h-10 rounded-lg px-2.5 text-[14px] text-pencil hover:bg-paper-2" onClick={() => setSaving(false)}>
              Cancel
            </button>
          </form>
        )}
        <div ref={list} className="flex-1 overflow-y-auto px-2 py-2" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
          {empty ? (
            <div className="flex flex-col gap-3 px-2 py-2">
              {savedViews.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-pencil">Saved views</p>
                  <div className="flex flex-wrap gap-1.5">
                    {savedViews.map((v) => {
                      const cnt = matchSavedView(openTasks, v).length;
                      return (
                        <span key={v.id} className="inline-flex min-h-9 items-center overflow-hidden rounded-full border border-rule bg-card pl-3 pr-1 text-[14px] text-ink">
                          <button
                            type="button"
                            className="py-1 text-left"
                            onClick={() => {
                              setQ(v.query);
                              setTag(v.tag ?? null);
                              setActive(0);
                            }}
                          >
                            {v.name} <span className="text-pencil">{cnt}</span>
                          </button>
                          <button type="button" aria-label={`Delete view ${v.name}`} className="ml-1 grid size-8 place-items-center rounded-full text-pencil hover:text-pen-red" onClick={() => void removeSavedView(v.id)}>
                            <X {...ICON} size={13} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-pencil">Quick filters</p>
                <div className="flex flex-wrap gap-1">
                  {STARTER_FILTERS.map((sf) => (
                    <button key={sf.query} type="button" className="rounded-full border border-rule bg-card px-2.5 py-1 text-[13px] text-ink hover:border-ink" onClick={() => setQ(sf.query)}>
                      {sf.label}
                    </button>
                  ))}
                </div>
              </div>
              {index.tags.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-pencil">Tags</p>
                  <div className="flex flex-wrap gap-1">
                    {index.tags.slice(0, 16).map((t) => (
                      <button key={t.tag} type="button" className="rounded-full border border-rule bg-card px-2.5 py-1 text-[14px] text-ink hover:border-ink" onClick={() => pickTag(t.tag)}>
                        {tagText(t.tag)} <span className="text-pencil">{t.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <p className="text-[13px] text-pencil">
                Combine filters like <code className="rounded bg-paper-2 px-1">energy:low &lt;=15m @home</code> or <code className="rounded bg-paper-2 px-1">in:week</code>, then tap <b>Pin view</b> to keep it on Today.
              </p>
            </div>
          ) : flat.length === 0 ? (
            <p className="px-3 py-8 text-center text-[15px] text-pencil">Nothing matches “{q.trim() || tagText(tag ?? '')}”.</p>
          ) : (
            groups.map((g) => (
              <Fragment key={g.title}>
                <p className="px-3 pb-1 pt-2 text-[12px] font-semibold uppercase tracking-wide text-pencil">{g.title}</p>
                {g.items.map((it) => {
                  n++;
                  const i = n;
                  return (
                    <button key={it.key} type="button" data-active={i === cur} className="block w-full text-left" onMouseMove={() => i !== cur && setActive(i)} onClick={it.run}>
                      {it.render(i === cur)}
                    </button>
                  );
                })}
              </Fragment>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
