// Projects (§8.2, A12.4, A14): each project with a progress ring; a project page with Tasks (list or board),
// Notes, and Metrics; new projects from templates.
import { useMemo, useState } from 'react';
import { lengthOf, DEFAULT_META, goalProgress, goalSummary, goalsFromFiles, cleanProject, isNoteFile, isProjectFolderName, listMarkdown, listText, projectMetrics, projectsOf, sequenceOf, toNote, todayStr, type Task } from '../core';
import { TaskViews } from './TaskViews';
import { useApp } from './ctx';
import { ExportCsvButton, ImportButton } from './Spreadsheet';
import { DoneTail } from './DoneTail';
import { GoalTab, NewGoal } from './Goals';
import { FileText, ICON, Plus, Target } from './icons';
import { Empty, Ring, SectionTitle, Segmented, Sheet, Toggle, btn, ghost, input, note } from './kit';
import { SortMenu, TaskList } from './TaskList';
import { useRemoteFolders } from './hooks';

export function ProjectsView() {
  const app = useApp();
  const { tasks, metas, files } = app;
  const goals = useMemo(() => goalsFromFiles(files), [files]);
  const [newGoal, setNewGoal] = useState(false);
  const remote = useRemoteFolders();
  const [adding, setAdding] = useState(false);
  const projects = useMemo(() => projectsOf(tasks, [...remote, ...Object.keys(metas), ...Object.keys(goals)]).filter((p) => p !== 'Inbox'), [tasks, remote, metas, goals]);
  return (
    <div data-testid="projects">
      <div className="mb-2 flex flex-wrap justify-end gap-1">
        <ImportButton className={`${ghost} text-ink-soft`} />
        <button type="button" className={`${ghost} flex items-center gap-1`} onClick={() => setAdding(true)} data-testid="new-project">
          <Plus {...ICON} size={18} /> New project
        </button>
        <button type="button" className={`${ghost} flex items-center gap-1`} onClick={() => setNewGoal(true)} data-testid="new-goal">
          <Target {...ICON} size={18} /> New goal
        </button>
      </div>
      {projects.length ? (
        <ul className="grid gap-0 md:grid-cols-2 md:gap-3 xl:grid-cols-3">
          {projects.map((p) => {
            const mine = tasks.filter((t) => t.project === p);
            const open = mine.filter((t) => t.status !== 'done');
            const progress = mine.length ? (mine.length - open.length) / mine.length : 0;
            const goal = goals[p];
            const mins = open.reduce((s, t) => s + lengthOf(t), 0);
            return (
              <li key={p}>
                <button type="button" className="flex min-h-16 w-full items-center gap-3 border-b border-rule text-left md:min-h-24 md:rounded-xl md:border md:bg-card md:p-4 md:shadow-sm md:hover:border-ink/40" onClick={() => app.openProject(p)} data-testid="project-row">
                  <Ring value={(goal && goalProgress(goal)) ?? progress} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[16px] font-medium text-ink">{p}</span>
                    <span className="block text-[13px] text-pencil">
                      {goal ? goalSummary(goal) : ''}
                      {goal && open.length ? ' · ' : ''}
                      {goal && !open.length ? '' : `${open.length} left`}
                      {mins ? ` · ~${mins >= 60 ? `${Math.round(mins / 6) / 10} h` : `${mins} min`}` : ''}
                      {metas[p]?.flow === 'sequential' ? ' · in order' : ''}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty action={{ label: 'New project', onClick: () => setAdding(true) }}>No projects yet. Make one here, or add +ProjectName when you capture a task.</Empty>
      )}
      {adding && <NewProject onClose={() => setAdding(false)} />}
      {newGoal && <NewGoal onClose={() => setNewGoal(false)} />}
    </div>
  );
}

function NewProject({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const [error, setError] = useState('');
  const [start, setStart] = useState(todayStr());
  const [templates, setTemplates] = useState<string[]>([]);
  useState(() => void app.rt.service.templateNames().then(setTemplates));
  return (
    <Sheet title="New project" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          if (!isProjectFolderName(cleanProject(name).split('/')[0])) return setError('Hacer uses that name itself. Try another.');
          const p = template ? await app.rt.service.newProjectFromTemplate(template, name, start) : await app.rt.service.createProject(name);
          onClose();
          app.openProject(p);
        }}
      >
        <label className={note}>
          Name
          <input className={`${input} mt-1`} value={name} onChange={(e) => (setName(e.target.value), setError(''))} autoFocus />
        </label>
        {error && (
          <p role="alert" className="text-[14px] text-pen-red">
            {error}
          </p>
        )}
        {templates.length > 0 && (
          <>
            <label className={note}>
              From a template
              <select className={`${input} mt-1`} value={template} onChange={(e) => setTemplate(e.target.value)}>
                <option value="">Blank project</option>
                {templates.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            {template && (
              <label className={note}>
                Start date (template dates count from here)
                <input type="date" className={`${input} mt-1`} value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
            )}
          </>
        )}
        <button type="submit" className={btn}>
          Create
        </button>
      </form>
    </Sheet>
  );
}

export function ProjectPage({ project, onClose }: { project: string; onClose: () => void }) {
  const app = useApp();
  const { tasks, metas, files, logs, rt } = app;
  const goal = useMemo(() => goalsFromFiles(files)[project] ?? null, [files, project]);
  const [tab, setTab] = useState<'goal' | 'tasks' | 'notes' | 'metrics'>(goal ? 'goal' : 'tasks');
  const [showDone, setShowDone] = useState(false);
  const [selectOpen, setSelectOpen] = useState(false);
  const meta = metas[project] ?? DEFAULT_META;
  const mine = tasks.filter((t) => t.project === project);
  const open = mine.filter((t) => t.status !== 'done');
  const notes = useMemo(() => files.filter((f) => !f.deleted && isNoteFile(f.path, f.content)).map((f) => toNote(f.path, f.content)).filter((n) => n.project === project), [files, project]);
  const m = useMemo(() => projectMetrics(project, tasks, logs, new Date(), meta.goal_date ?? null), [project, tasks, logs, meta.goal_date]);
  const seq = meta.flow === 'sequential' ? sequenceOf(open, meta) : null;

  return (
    <Sheet title={project} onClose={onClose} testId="project-page" wide>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Project view"
          value={tab}
          onChange={setTab}
          options={[
            ...(goal ? ([['goal', 'Goal']] as const) : []),
            ['tasks', `Tasks ${open.length}`],
            ['notes', `Notes ${notes.length}`],
            ['metrics', 'Metrics'],
            ...(goal ? [] : ([['goal', 'Goal']] as const)),
          ]}
        />
      </div>

      {tab === 'goal' && <GoalTab project={project} goal={goal} by={meta.goal_date ?? null} />}

      {tab === 'tasks' && (
        <TaskViews key={project} scope={`project:${project}`} tasks={mine}>
          <Toggle on={meta.flow === 'sequential'} onChange={(v) => void rt.service.setProjectFlow(project, v ? 'sequential' : 'parallel')} label="Do these in order" hint="Only the next step shows on Today; drag to change the order." />
          <SectionTitle
            right={
              <span className="flex items-center gap-1.5">
                {open.length > 0 && (
                  <button
                    type="button"
                    data-testid="project-select-toggle"
                    className="min-h-10 rounded-full px-2.5 text-[13px] font-medium text-pencil hover:bg-paper-2 hover:text-ink"
                    onClick={() => setSelectOpen((v) => !v)}
                  >
                    {selectOpen ? 'Done' : 'Select'}
                  </button>
                )}
                {!seq && <SortMenu listKey={`project:${project}`} />}
              </span>
            }
          >
            Open · {open.length}
          </SectionTitle>
          {open.length ? (
            seq ? (
              <TaskList tasks={seq} listKey={`seq:${project}`} selectMode={selectOpen} onSelectModeChange={setSelectOpen} />
            ) : (
              <TaskList tasks={open} listKey={`project:${project}`} selectMode={selectOpen} onSelectModeChange={setSelectOpen} />
            )
          ) : (
            <Empty>All done here.</Empty>
          )}
          {mine.length > open.length && (
            <button type="button" className={`${ghost} mt-2`} onClick={() => setShowDone(!showDone)}>
              {showDone ? 'Hide' : 'Show'} done ({mine.length - open.length})
            </button>
          )}
          {showDone ? <TaskList tasks={mine.filter((t) => t.status === 'done')} listKey={null} /> : <DoneTail belongs={(t) => t.project === project} />}
          <div className="mt-6 flex flex-wrap gap-2 border-t border-rule pt-4">
            <ShareListButton name={project} tasks={open} />
            <ExportCsvButton name={project} tasks={mine} />
            <SaveTemplate project={project} />
            {open.length === 0 && (mine.length > 0 || goal) && (
              <button type="button" className={ghost} onClick={() => void rt.service.archiveProject(project).then(onClose)}>
                Archive project
              </button>
            )}
          </div>
        </TaskViews>
      )}

      {tab === 'notes' && (
        <>
          <button type="button" className={`${ghost} mb-2 flex items-center gap-1`} onClick={async () => app.openNote(await rt.service.createNote(project, `Note ${new Date().toLocaleDateString()}`))}>
            <Plus {...ICON} size={18} /> New note
          </button>
          {notes.length ? (
            <ul>
              {notes.map((n) => (
                <li key={n.path}>
                  <button type="button" className="flex min-h-14 w-full items-center gap-3 border-b border-rule text-left" onClick={() => app.openNote(n.path)}>
                    <FileText {...ICON} size={18} className="text-pencil" />
                    <span className="truncate text-[16px] text-ink">{n.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Meeting notes, plans and research live here, next to the tasks.</Empty>
          )}
        </>
      )}

      {tab === 'metrics' && <Metrics m={m} project={project} goal={meta.goal_date ?? ''} hasGoal={!!goal} />}
    </Sheet>
  );
}

function Metrics({ m, project, goal, hasGoal }: { m: ReturnType<typeof projectMetrics>; project: string; goal: string; hasGoal: boolean }) {
  const { rt, metas } = useApp();
  const max = Math.max(1, ...m.burndown.map((b) => b.open));
  const stuckColor = m.stuckDays === null ? '' : m.stuckDays >= 14 ? 'text-pen-red' : m.stuckDays >= 7 ? 'text-[#a15c00] dark:text-[#ffb454]' : '';
  const rows: [string, string][] = [
    ['Progress', `${m.done} of ${m.done + m.open}`],
    ['Remaining effort', m.remainingMinutes >= 60 ? `${Math.round(m.remainingMinutes / 6) / 10} h` : `${m.remainingMinutes} min`],
    ['Pace', `${m.pacePerWeek} a week (last 4 weeks)`],
    ['Forecast', m.forecast ? `done around ${new Date(`${m.forecast}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : 'needs 3 weeks of data'],
  ];
  return (
    <div className="flex flex-col gap-4" data-testid="metrics">
      <div className="flex items-center gap-4">
        <Ring value={m.progress} size={72} />
        <div>
          <p className="text-[28px] font-semibold text-ink">{Math.round(m.progress * 100)}%</p>
          {m.stuckDays !== null && <p className={`text-[14px] ${stuckColor || 'text-ink-soft'}`}>Last finished {m.stuckDays === 0 ? 'today' : `${m.stuckDays} days ago`}</p>}
        </div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[15px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-soft">{k}</dt>
            <dd className="text-ink">{v}</dd>
          </div>
        ))}
        {m.goal && !hasGoal && (
          <div className="contents">
            <dt className="text-ink-soft">Goal</dt>
            <dd className={m.goal.onTrack ? 'text-ink' : 'text-pen-red'}>{m.goal.onTrack ? 'on track' : `${m.goal.weeksBehind} week${m.goal.weeksBehind === 1 ? '' : 's'} behind`}</dd>
          </div>
        )}
      </dl>
      <div>
        <p className={`${note} mb-1`}>Open tasks, last 8 weeks</p>
        <svg viewBox="0 0 160 48" className="h-24 w-full" role="img" aria-label="Burn-down chart">
          <polyline fill="none" stroke="var(--ink)" strokeWidth="2" points={m.burndown.map((b, i) => `${(i / (m.burndown.length - 1)) * 156 + 2},${46 - (b.open / max) * 42}`).join(' ')} />
        </svg>
      </div>
      <label className={note}>
        Goal date
        <input
          type="date"
          className={`${input} mt-1 w-auto`}
          value={goal}
          onChange={(e) => {
            const meta = metas[project] ?? DEFAULT_META;
            void rt.service.writeMeta(project, { ...meta, goal_date: e.target.value || null });
          }}
        />
      </label>
    </div>
  );
}

export function ShareListButton({ name, tasks }: { name: string; tasks: Task[] }) {
  const share = async (kind: 'text' | 'md') => {
    const text = kind === 'text' ? listText(name, tasks) : listMarkdown(name, tasks);
    const { shareContent } = await import('./share');
    await shareContent({ title: name, text, file: kind === 'md' ? { name: `${name}.md`, mime: 'text/markdown', content: text } : undefined });
  };
  return (
    <>
      <button type="button" className={ghost} onClick={() => void share('text')}>
        Share list
      </button>
      <button type="button" className={ghost} onClick={() => void share('md')}>
        Share as .md
      </button>
    </>
  );
}

function SaveTemplate({ project }: { project: string }) {
  const { rt } = useApp();
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={ghost} disabled={done} onClick={() => void rt.service.saveAsTemplate(project, project).then(() => setDone(true))}>
      {done ? 'Saved as template' : 'Save as template'}
    </button>
  );
}
