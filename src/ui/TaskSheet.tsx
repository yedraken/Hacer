// Task details: every field, notes with [[links]], steps, reminders, repeats, history. Saves as you go.
import { useEffect, useMemo, useRef, useState } from 'react';
import { platform } from '../adapters/platform';
import type { TaskPatch } from '../app/taskService';
import {
  CATEGORIES,
  ENERGY,
  IMPORTANT_TAG,
  MINUTES,
  STATUSES,
  agoLabel,
  createdAt,
  describeEvent,
  describeRec,
  describeReminder,
  isEvent,
  projectsOf,
  reminderPicks,
  todayStr,
  type SubTask,
  type Task,
} from '../core';
import { Checkbox } from './Checkbox';
import { useApp } from './ctx';
import { AlarmClock, ArrowDown, ArrowUp, CalendarPlus, ICON, Link2, Loader2, Mail, Plus, Repeat, Share2, Sparkles, Sprout, Star, Trash2, X } from './icons';
import { SectionTitle, Segmented, Sheet, chip, input, note } from './kit';
import { Backlinks, useLinkables } from './NoteEditor';
import { ChipEditor, Markdown, SnoozeMenu, StatusBadge, WaitsFor, useStatuses } from './round3';
import { SIZE_LABEL, contextKey, contextTag, contextsInUse, resolveLink } from '../core';
import { settings } from '../app/settings';

const STATUS_LABEL = { todo: 'To do', doing: 'Doing', done: 'Done' } as const;
const REPEATS: [string, string][] = [
  ['', 'Doesn’t repeat'],
  ['daily', 'Every day'],
  ['weekdays', 'Weekdays'],
  ['weekly', 'Every week'],
  ['every:2w', 'Every 2 weeks'],
  ['monthly', 'Every month'],
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-medium text-pencil">{label}</span>
      {children}
    </div>
  );
}

export function TaskSheet({ initial, onClose }: { initial: Task; onClose: () => void }) {
  const app = useApp();
  const { rt, tasks, logs, s, hasAi } = app;
  const service = rt.service;
  const live = tasks.find((x) => x.id === initial.id);
  const [t, setT] = useState<Task>(live ?? initial);
  const [tab, setTab] = useState<'details' | 'history'>('details');
  const [newStep, setNewStep] = useState('');
  const [breaking, setBreaking] = useState(false);
  const [editNotes, setEditNotes] = useState(!initial.notes);
  const [parent, setParent] = useState<string | null>(null);
  const pathRef = useRef(initial.path);
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<TaskPatch>({});
  const created = createdAt(initial.id);
  const projects = useMemo(() => projectsOf(tasks, Object.keys(app.metas)), [tasks, app.metas]);

  // Follow edits made elsewhere (sync, widget) unless we're typing.
  useEffect(() => {
    if (live && !textTimer.current) {
      pathRef.current = live.path;
      setT(live);
    }
  }, [live]);

  const chain = useRef<Promise<void>>(Promise.resolve());
  const save = (patch: TaskPatch, skipTodayCheck = false) => {
    chain.current = chain.current.then(async () => {
      const next = await service.update(pathRef.current, patch, { skipTodayCheck });
      if (next) {
        pathRef.current = next.path;
        if (patch.due_date !== undefined && next.due_date !== patch.due_date) setT((c) => ({ ...c, due_date: next.due_date }));
      }
    });
    return chain.current;
  };
  const flush = (): Promise<void> => {
    if (textTimer.current) clearTimeout(textTimer.current);
    textTimer.current = null;
    const p = pending.current;
    pending.current = {};
    if (Object.keys(p).length) return save(p);
    return chain.current;
  };
  const setText = (patch: TaskPatch) => {
    setT((c) => ({ ...c, ...patch }) as Task);
    pending.current = { ...pending.current, ...patch };
    if (textTimer.current) clearTimeout(textTimer.current);
    textTimer.current = setTimeout(flush, 500);
  };
  const setNow = (patch: TaskPatch, skip = false) => {
    setT((c) => ({ ...c, ...patch }) as Task);
    void save(patch, skip);
  };
  const close = () => {
    flush();
    onClose();
  };
  const steps = (subtasks: SubTask[]) => setNow({ subtasks });
  const starred = t.tags.includes(IMPORTANT_TAG);
  const remind = describeReminder(t, s.reminders.defaultBefore);
  const log = logs.get(t.id) ?? [];
  const statuses = useStatuses();
  const linkables = useLinkables();
  const [workflows, setWorkflows] = useState<string[]>([]);
  useEffect(() => void service.workflowNames().then(setWorkflows), [service]);
  const openLink = async (target: string) => {
    const hits = resolveLink(target, linkables, t.project);
    const hit = hits[0];
    if (hit) {
      const task = tasks.find((x) => x.path === hit.path);
      if (task) app.openTask(task);
      else app.openNote(hit.path);
    } else app.openNote(await service.createNote(t.project, target));
  };
  const attach = (file: File) => {
    if (file.size > 3_000_000) return alert('Images up to 3 MB.');
    const r = new FileReader();
    r.onload = async () => {
      const ref = await service.addAttachment(t.id, file.name, String(r.result));
      setNow({ notes: `${t.notes}${t.notes ? '\n\n' : ''}![${file.name}](${ref})` });
    };
    r.readAsDataURL(file);
  };
  const nag = t.tags.includes('nag');
  const here = t.tags.includes('remind-here');
  const rememberHere = async () => {
    const { platform: pl } = await import('../adapters/platform');
    let pos: { lat: number; lng: number } | null = null;
    if (pl === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      pos = await TriageNative.currentLocation().catch(() => null);
      const { granted } = await TriageNative.backgroundLocationStatus().catch(() => ({ granted: false }));
      if (!granted && confirm('To remind you when you arrive, Android needs location “Allow all the time” for Hacer. Open settings?')) await TriageNative.openAppSettings();
    }
    if (!pos) return alert('Couldn’t get your location.');
    const name = prompt('Name this place', 'Here') || 'Here';
    const chips = [...(t.chips ?? []).filter((c) => c.type !== 'place'), { type: 'place' as const, name, uri: `geo:${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}?q=${encodeURIComponent(name)}&r=150` }];
    setNow({ chips, tags: [...new Set([...t.tags, 'remind-here'])] }, true);
  };

  const setReminder = async (value: string | null) => {
    setNow({ reminder: value }, true);
    if (value && platform === 'web' && typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
    if (value && platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      const { granted } = await TriageNative.exactAlarmStatus().catch(() => ({ granted: true }));
      if (!granted && confirm('To ring on time, Hacer needs the “Alarms & reminders” permission. Open settings?')) await TriageNative.openExactAlarmSettings();
    }
  };

  return (
    <Sheet
      title={
        <span className="flex items-center gap-1">
          {STATUS_LABEL[t.status]}
          {created && <span className="text-[13px] font-normal text-pencil">· added {agoLabel(created)}</span>}
        </span>
      }
      onClose={close}
      side
      testId="task-sheet"
      actions={
        <>
          <button type="button" aria-label={starred ? 'Unstar' : 'Star'} aria-pressed={starred} className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => setNow({ tags: starred ? t.tags.filter((x) => x !== IMPORTANT_TAG) : [...t.tags, IMPORTANT_TAG] }, true)}>
            <Star {...ICON} className={starred ? 'fill-current' : ''} />
          </button>
          <button type="button" aria-label="Share" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => (flush(), app.share(t))}>
            <Share2 {...ICON} />
          </button>
        </>
      }
    >
      <div className="flex items-start gap-1">
        <Checkbox checked={t.status === 'done'} onToggle={() => void service.setStatus(pathRef.current, t.status === 'done' ? 'todo' : 'done').then((next) => t.status !== 'done' && next?.status === 'done' && close())} label="Done" />
        <textarea aria-label="Title" rows={1} className="min-h-12 flex-1 resize-none [field-sizing:content] break-words bg-transparent py-2.5 text-[20px] font-semibold leading-snug text-ink focus:outline-none" value={t.title} onChange={(e) => setText({ title: e.target.value.replace(/\n/g, ' ') })} onBlur={flush} />
      </div>
      {(t.chips?.length || t.custom_status) ? (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <StatusBadge status={t.custom_status} />
        </div>
      ) : null}
      <Segmented
        label="Task tab"
        value={tab}
        onChange={setTab}
        options={[
          ['details', 'Details'],
          ['history', `History ${log.length}`],
        ]}
      />

      {tab === 'history' ? (
        <ol className="mt-3 border-l-2 border-rule pl-4" data-testid="history">
          {[...log].reverse().map((e, i) => (
            <li key={i} className="relative mb-3">
              <span className="absolute -left-[1.4rem] top-1.5 size-2.5 rounded-full bg-ink" />
              <p className="text-[15px] text-ink">{describeEvent(e)}</p>
              <p className="text-[12px] text-pencil">{new Date(e.t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
            </li>
          ))}
          {!log.length && <p className={note}>No history yet.</p>}
        </ol>
      ) : (
        <div className="mt-3 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date">
              <input type="date" className={input} value={t.due_date ?? ''} onChange={(e) => setNow({ due_date: e.target.value || null })} />
            </Field>
            <Field label="Time">
              <input type="time" className={input} value={t.due_time ?? ''} onChange={(e) => setNow({ due_time: e.target.value || null }, true)} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={chip(t.due_date === todayStr())} onClick={() => void service.addToToday(pathRef.current)}>
              Today
            </button>
            <button type="button" className={chip(false)} onClick={() => setNow({ due_date: null, due_time: null })}>
              No date
            </button>
            <button type="button" className={`${chip(isEvent(t))} flex items-center gap-1`} onClick={() => void (isEvent(t) ? service.removeFromCalendar(pathRef.current) : service.addToCalendar(pathRef.current))}>
              <CalendarPlus {...ICON} size={15} /> {isEvent(t) ? 'In calendar' : 'Add to calendar'}
            </button>
          </div>

          <Field label={`Reminder${remind ? ` · ${remind}` : ''}`}>
            <div className="flex flex-wrap gap-1" data-testid="reminder-picks">
              {reminderPicks().map((p) => (
                <button key={p.label} type="button" className={chip(t.reminder === p.value)} onClick={() => void setReminder(p.value)}>
                  {p.label}
                </button>
              ))}
              <input type="datetime-local" aria-label="Remind at" className="min-h-10 rounded-full border border-rule bg-card px-3 text-[14px]" value={t.reminder && /T/.test(t.reminder) ? t.reminder : ''} onChange={(e) => void setReminder(e.target.value || null)} />
              {(t.reminder || remind) && (
                <button type="button" className={chip(false)} onClick={() => void setReminder(t.reminder ? null : 'off')}>
                  <AlarmClock {...ICON} size={14} className="inline" /> Off
                </button>
              )}
            </div>
          </Field>

          <Field label="Status">
            <div className="flex flex-wrap gap-1">
              {statuses.map((st) => (
                <button key={st} type="button" className={chip(t.custom_status === st)} onClick={() => setNow({ custom_status: t.custom_status === st ? null : st }, true)}>
                  {st}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Links, contacts, files">
            <ChipEditor task={t} />
          </Field>

          <Field label={t.snoozed_until ? `Snoozed until ${new Date(t.snoozed_until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Snooze (hide until)'}>
            <SnoozeMenu task={t} />
          </Field>

          <Field label="Waits for">
            <WaitsFor task={t} />
          </Field>

          <Field label="Where / lists (@)">
            <ContextToggles task={t} onTags={(tags) => setNow({ tags }, true)} />
          </Field>

          <div className="flex flex-wrap gap-1">
            <button type="button" className={chip(nag)} onClick={() => setNow({ tags: nag ? t.tags.filter((x) => x !== 'nag') : [...t.tags, 'nag'] }, true)}>
              {nag ? '✓ ' : ''}Must not miss (full-screen alarm)
            </button>
            <button type="button" className={chip(here)} onClick={() => void (here ? setNow({ tags: t.tags.filter((x) => x !== 'remind-here'), chips: (t.chips ?? []).filter((c) => c.type !== 'place') }, true) : rememberHere())}>
              {here ? '✓ Reminds you here' : 'Remind me when I’m here'}
            </button>
          </div>

          <Field label="Repeat">
            <div className="flex items-center gap-2">
              <Repeat {...ICON} size={18} className="text-pencil" />
              <select aria-label="Repeat" className={input} value={REPEATS.some(([v]) => v === (t.recurrence ?? '')) ? (t.recurrence ?? '') : 'custom'} onChange={(e) => setNow({ recurrence: e.target.value || null, due_date: t.due_date ?? (e.target.value ? todayStr() : t.due_date) }, true)}>
                {REPEATS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
                {t.recurrence && !REPEATS.some(([v]) => v === t.recurrence) && <option value="custom">{describeRec(t.recurrence)}</option>}
              </select>
            </div>
          </Field>

          <label className="flex min-h-10 cursor-pointer items-center gap-2 text-[14px] text-ink-soft">
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => e.target.files?.[0] && attach(e.target.files[0])} />
            📎 Add an image to the notes
          </label>

          <Field label="Steps">
            <ul className="flex flex-col" data-testid="subtasks">
              {t.subtasks.map((st, i) => {
                const linkedTitle = service.linkedStepTitle(st.text);
                const linkedTask = linkedTitle ? app.allTasks.find((x) => x.path !== t.path && x.title.toLowerCase() === linkedTitle.toLowerCase()) : null;
                const closeStepMenu = (e: React.MouseEvent<HTMLElement>) => {
                  const det = e.currentTarget.closest('details');
                  if (det) det.open = false;
                };
                return (
                  <li key={i} className="flex min-h-12 items-center gap-1">
                    <Checkbox small checked={st.done} onToggle={() => void flush().then(() => service.toggleSubtask(pathRef.current, i))} label={`Step ${i + 1}`} />
                    {linkedTask ? (
                      <button
                        type="button"
                        className={`flex min-h-12 min-w-0 flex-1 items-center gap-1.5 text-left text-[16px] underline decoration-rule underline-offset-2 hover:decoration-ink ${st.done ? 'text-pencil line-through' : 'text-ink'}`}
                        onClick={() => void flush().then(() => app.openTask(linkedTask))}
                      >
                        <Link2 {...ICON} size={15} className="shrink-0 text-pencil" />
                        <span className="truncate">{linkedTask.title}</span>
                      </button>
                    ) : (
                      <input
                        className={`min-h-12 min-w-0 flex-1 bg-transparent text-[16px] focus:outline-none ${st.done ? 'text-pencil line-through' : 'text-ink'}`}
                        value={st.text}
                        aria-label={`Step ${i + 1}`}
                        onChange={(e) => setText({ subtasks: t.subtasks.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
                        onBlur={() => void flush()}
                      />
                    )}
                    <details className="relative">
                      <summary className="grid size-10 cursor-pointer list-none place-items-center rounded-full text-pencil hover:bg-paper-2" aria-label="Step actions">
                        ⋯
                      </summary>
                      <div className="absolute right-0 z-10 flex w-52 flex-col rounded-md border border-rule bg-card shadow-lg">
                        {i > 0 && (
                          <button
                            type="button"
                            className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                            onClick={(e) => {
                              closeStepMenu(e);
                              steps(t.subtasks.map((x, j) => (j === i - 1 ? t.subtasks[i] : j === i ? t.subtasks[i - 1] : x)));
                            }}
                          >
                            <ArrowUp {...ICON} size={14} className="inline" /> Move up
                          </button>
                        )}
                        {i < t.subtasks.length - 1 && (
                          <button
                            type="button"
                            className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                            onClick={(e) => {
                              closeStepMenu(e);
                              steps(t.subtasks.map((x, j) => (j === i + 1 ? t.subtasks[i] : j === i ? t.subtasks[i + 1] : x)));
                            }}
                          >
                            <ArrowDown {...ICON} size={14} className="inline" /> Move down
                          </button>
                        )}
                        {linkedTask ? (
                          <>
                            <button
                              type="button"
                              className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                              onClick={(e) => {
                                closeStepMenu(e);
                                void flush().then(() => app.openTask(linkedTask));
                              }}
                            >
                              Open linked task
                            </button>
                            <button
                              type="button"
                              className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                              onClick={(e) => {
                                closeStepMenu(e);
                                steps(t.subtasks.map((x, j) => (j === i ? { ...x, text: linkedTask.title } : x)));
                              }}
                            >
                              Unlink (keep as plain step)
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                            onClick={(e) => {
                              closeStepMenu(e);
                              void flush().then(() => service.stepToTask(pathRef.current, i));
                            }}
                          >
                            Make step a task
                          </button>
                        )}
                        <button
                          type="button"
                          className="min-h-11 px-3 text-left text-[14px] hover:bg-paper-2"
                          onClick={(e) => {
                            closeStepMenu(e);
                            void flush();
                            app.delegate(t, i);
                          }}
                        >
                          Delegate…
                        </button>
                        <button
                          type="button"
                          className="min-h-11 px-3 text-left text-[14px] text-pen-red hover:bg-paper-2"
                          onClick={(e) => {
                            closeStepMenu(e);
                            steps(t.subtasks.filter((_, j) => j !== i));
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newStep.trim()) return;
                steps([...t.subtasks, { text: newStep.trim(), done: false }]);
                setNewStep('');
              }}
            >
              <Plus {...ICON} size={18} className="mx-3 text-pencil" />
              <input className="min-h-12 flex-1 bg-transparent text-[16px] placeholder:text-pencil focus:outline-none" placeholder="Add a step" value={newStep} onChange={(e) => setNewStep(e.target.value)} aria-label="New step" />
            </form>
            <div className="flex flex-wrap gap-1">
              {workflows.map((w) => (
                <button key={w} type="button" className={chip(false)} onClick={() => void service.applyWorkflow(pathRef.current, w)}>
                  + {w}
                </button>
              ))}
              {t.subtasks.length > 0 && (
                <button
                  type="button"
                  className={chip(false)}
                  onClick={() => {
                    const n = prompt('Save these steps as a workflow called', t.title);
                    if (n) void service.saveWorkflow(pathRef.current, n).then(() => service.workflowNames().then(setWorkflows));
                  }}
                >
                  Save as workflow
                </button>
              )}
            </div>
            {hasAi && (
              <button type="button" disabled={breaking} className="flex min-h-12 items-center gap-2 self-start rounded-lg px-3 text-[15px] text-ink hover:bg-paper-2" onClick={async () => (setBreaking(true), await service.breakdown(pathRef.current), setBreaking(false))}>
                {breaking ? <Loader2 {...ICON} size={18} className="animate-spin" /> : <Sparkles {...ICON} size={18} />} Break it down
              </button>
            )}
          </Field>

          <Field label="Notes">
            {editNotes ? (
              <textarea className={`${input} min-h-28 py-2`} value={t.notes} placeholder="Details, links, [[Note name]]…" onChange={(e) => setText({ notes: e.target.value })} onBlur={() => (flush(), t.notes && setEditNotes(false))} autoFocus={!!initial.notes} />
            ) : (
              <div role="button" tabIndex={0} className="min-h-12 cursor-text rounded-lg border border-rule bg-card p-3 text-left" onClick={(e) => !(e.target as HTMLElement).closest('a,button') && setEditNotes(true)} onKeyDown={(e) => e.key === 'Enter' && setEditNotes(true)}>
                <Markdown text={t.notes} onLink={(x) => void openLink(x)} />
              </div>
            )}
          </Field>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="Minutes">
              <div className="flex flex-wrap gap-1">
                {MINUTES.map((m) => (
                  <button key={m} type="button" className={chip(t.estimated_minutes === m)} onClick={() => setNow({ estimated_minutes: m })}>
                    {s.tshirtSizes ? `${SIZE_LABEL[m]} · ${m}` : m}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Energy">
              <div className="flex gap-1">
                {ENERGY.map((e) => (
                  <button key={e} type="button" className={chip((t.energy_level ?? 'medium') === e)} onClick={() => setNow({ energy_level: e })}>
                    {e === 'low' ? '● low' : e === 'medium' ? '●● medium' : '●●● high'}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Urgency">
              <div className="flex gap-1">
                {[1, 2, 3, 4, 5].map((u) => (
                  <button key={u} type="button" className={chip(t.urgency_score === u)} onClick={() => setNow({ urgency_score: u })}>
                    {u}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Category">
              <select className={input} value={t.category} onChange={(e) => setNow({ category: e.target.value as Task['category'] })}>
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="Project">
              <select className={input} value={t.project} onChange={(e) => setNow({ project: e.target.value === '__new' ? prompt('New project name') || t.project : e.target.value })}>
                {projects.map((p) => (
                  <option key={p}>{p}</option>
                ))}
                <option value="__new">New project…</option>
              </select>
            </Field>
            <Field label="Status">
              <select className={input} value={t.status} onChange={(e) => void service.setStatus(pathRef.current, e.target.value as Task['status'])}>
                {STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABEL[st]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {t.assignee !== 'self' && <p className={note}>Delegated to {t.assignee}.</p>}

          <SectionTitle>More</SectionTitle>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={`${chip(false)} flex items-center gap-1`} onClick={() => (flush(), app.delegate(t))}>
              <Mail {...ICON} size={15} /> Delegate…
            </button>
            <button type="button" className={chip(false)} onClick={() => setParent('')}>
              Make this a step of…
            </button>
            <button type="button" className={`${chip(false)} flex items-center gap-1`} onClick={() => void service.toSomeday(pathRef.current).then(close)}>
              <Sprout {...ICON} size={15} /> Someday
            </button>
            <button type="button" className={`${chip(false)} flex items-center gap-1 text-pen-red`} onClick={() => void service.remove(pathRef.current).then(close)}>
              <Trash2 {...ICON} size={15} /> Delete
            </button>
          </div>
          {parent !== null && (
            <div className="rounded-lg border border-rule p-2">
              <input className={input} placeholder="Find the parent task" value={parent} onChange={(e) => setParent(e.target.value)} autoFocus aria-label="Parent task" />
              {tasks
                .filter((x) => x.path !== t.path && x.status !== 'done' && x.title.toLowerCase().includes(parent.toLowerCase()))
                .slice(0, 6)
                .map((x) => (
                  <button key={x.path} type="button" className="flex min-h-11 w-full items-center px-2 text-left text-[15px] hover:bg-paper-2" onClick={() => void service.makeStepOf(pathRef.current, x.path).then(close)}>
                    {x.title} <span className="ml-1 text-pencil">· {x.project}</span>
                  </button>
                ))}
              <button type="button" className="mt-1 grid size-10 place-items-center" aria-label="Cancel" onClick={() => setParent(null)}>
                <X {...ICON} size={16} />
              </button>
            </div>
          )}
          <Backlinks title={t.title} />
        </div>
      )}
    </Sheet>
  );
}

/** Toggle a task's @lists: your contexts plus any @list already in use, and a box to add a new one. */
function ContextToggles({ task: t, onTags }: { task: Task; onTags: (tags: string[]) => void }) {
  const { tasks } = useApp();
  const [adding, setAdding] = useState('');
  const names = [...new Set([...settings.get().contexts.map((c) => contextKey(c.name)), ...contextsInUse(tasks).map((u) => u.name), ...t.tags.filter((g) => g.startsWith('@')).map((g) => g.slice(1))])];
  const toggle = (n: string) => onTags(t.tags.includes(contextTag(n)) ? t.tags.filter((g) => g !== contextTag(n)) : [...t.tags, contextTag(n)]);
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="context-toggles">
      {names.map((n) => (
        <button key={n} type="button" aria-pressed={t.tags.includes(contextTag(n))} className={chip(t.tags.includes(contextTag(n)))} onClick={() => toggle(n)}>
          @{n}
        </button>
      ))}
      <input
        className={`${input} w-28`}
        placeholder="+ @new"
        aria-label="Add to a new list"
        value={adding}
        onChange={(e) => setAdding(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !adding.trim()) return;
          const n = contextKey(adding.trim());
          if (!t.tags.includes(contextTag(n))) onTags([...t.tags, contextTag(n)]);
          setAdding('');
        }}
      />
    </div>
  );
}
