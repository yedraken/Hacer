// Project templates (A12.4): /Templates/<Name>/ holds task files; "Due: +3d" body lines are relative dates.
import { addDays, parseYmd, ymd } from './dates';
import { fileStem, newId } from './files';
import { parseTaskFile, serializeTask } from './frontmatter';
import { TEMPLATES, type Task } from './types';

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

/** Project templates. /Templates/Workflows (task templates) and /Templates/Events (prep lists) aren't projects. */
export function templateNames(paths: string[]): string[] {
  const set = new Set<string>();
  const saved = new Set(paths.filter((p) => /\/_project\.yaml$/i.test(p)).map((p) => p.split('/')[2]?.toLowerCase()));
  for (const p of paths) {
    const m = /^\/Templates\/([^/]+)\//i.exec(p);
    if (m && (!/^(workflows|events)$/i.test(m[1]) || saved.has(m[1].toLowerCase()))) set.add(m[1]);
  }
  return [...set].sort();
}

// ---------- task templates: a named list of steps (packing list, weekly shop) you reuse ----------
// One Markdown checklist each in /Templates/Workflows/, so they sync, encrypt and back up like tasks.

const TASK_TEMPLATE = /^\/templates\/workflows\/([^/]+)\.md$/i;
const STEP = /^\s*[-*] \[[ xX]\] (.+)$/;
const HEADING = /^#\s+(.+)$/;

export interface TaskTemplate {
  path: string;
  name: string;
  items: string[];
}

export const taskTemplatePath = (name: string) => `/${TEMPLATES}/Workflows/${fileStem(name, 60)}.md`;

export function parseTaskTemplate(path: string, content: string): TaskTemplate | null {
  const stem = TASK_TEMPLATE.exec(path)?.[1];
  if (!stem) return null;
  const lines = content.split(/\r?\n/);
  const heading = lines.map((l) => HEADING.exec(l)?.[1].trim()).find((x) => !!x);
  // The heading keeps characters a file name can't ("Gym/swim"), but a file renamed by hand goes by its new name.
  const name = heading && [40, 60].some((n) => fileStem(heading, n).toLowerCase() === stem.toLowerCase()) ? heading : stem;
  return { path, name, items: lines.map((l) => STEP.exec(l)?.[1].trim()).filter((x): x is string => !!x) };
}

export function taskTemplates(files: { path: string; content: string; deleted?: boolean }[]): TaskTemplate[] {
  return files
    .filter((f) => !f.deleted)
    .map((f) => parseTaskTemplate(f.path, f.content))
    .filter((x): x is TaskTemplate => !!x)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The file for a template. Anything else written in the file by hand is kept above the list. */
export function serializeTaskTemplate(name: string, items: string[], previous = ''): string {
  const own = previous.split(/\r?\n/).filter((l) => l.trim() && !STEP.test(l) && !HEADING.test(l));
  return `# ${name}\n\n${own.length ? `${own.join('\n')}\n\n` : ''}${items.map((t) => `- [ ] ${t}`).join('\n')}\n`;
}

/** One item per line, as typed or pasted: bullets, numbers and tick boxes are dropped. */
export function itemsFromText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]\s+(?:\[[ xX]?\]\s*)?|[☐☑✓]\s*|\d+[.)]\s+)/, '').trim())
    .filter(Boolean);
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
