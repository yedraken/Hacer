// Project templates (A12.4): /Templates/<Name>/ holds task files; "Due: +3d" body lines are relative dates.
import { addDays, parseYmd, ymd } from './dates';
import { newId } from './files';
import { parseTaskFile, serializeTask } from './frontmatter';
import type { Task } from './types';

const DUE_LINE = /^Due:\s*(start|\+\d+[dw])\s*$/im;

export function resolveDue(spec: string, start: string): string {
  if (spec.toLowerCase() === 'start') return start;
  const m = /^\+(\d+)([dw])$/i.exec(spec);
  if (!m) return start;
  return ymd(addDays(parseYmd(start), +m[1] * (m[2].toLowerCase() === 'w' ? 7 : 1)));
}

export interface TemplateFile {
  path: string;
  content: string;
}

export function templateNames(paths: string[]): string[] {
  const set = new Set<string>();
  for (const p of paths) {
    const m = /^\/Templates\/([^/]+)\//i.exec(p);
    if (m) set.add(m[1]);
  }
  return [...set].sort();
}

/** Copies of a template's tasks for a new project: fresh ids, resolved dates, steps unticked. */
export function instantiateTemplate(files: TemplateFile[], start: string): { tasks: Task[]; meta: string | null } {
  const tasks: Task[] = [];
  let meta: string | null = null;
  for (const f of files) {
    if (f.path.toLowerCase().endsWith('/_project.yaml')) {
      meta = f.content;
      continue;
    }
    if (!f.path.toLowerCase().endsWith('.md')) continue;
    const t = parseTaskFile(f.path, f.content, newId);
    const due = DUE_LINE.exec(t.notes);
    tasks.push({
      ...t,
      id: newId(),
      status: 'todo',
      due_date: due ? resolveDue(due[1], start) : t.due_date,
      notes: t.notes.replace(DUE_LINE, '').trim(),
      subtasks: t.subtasks.map((s) => ({ ...s, done: false })),
      completed_at: null,
      calendar_event: null,
      rank: null,
    });
  }
  return { tasks, meta };
}

/** Template files from a project's open tasks, with "Due: +Nd" offsets from the earliest date. */
export function templateFromTasks(tasks: Task[]): { name: string; content: string }[] {
  const dates = tasks.map((t) => t.due_date).filter((d): d is string => !!d).sort();
  const start = dates[0] ?? null;
  return tasks
    .filter((t) => t.status !== 'done')
    .map((t) => {
      const off = start && t.due_date ? Math.round((parseYmd(t.due_date).getTime() - parseYmd(start).getTime()) / 86_400_000) : null;
      const notes = [off !== null ? (off === 0 ? 'Due: start' : `Due: +${off}d`) : '', t.notes].filter(Boolean).join('\n\n');
      return { name: t.title, content: serializeTask({ ...t, due_date: null, due_time: null, due_part: null, reminder: null, rank: null, calendar_event: null, completed_at: null, notes, subtasks: t.subtasks.map((s) => ({ ...s, done: false })) }) };
    });
}
