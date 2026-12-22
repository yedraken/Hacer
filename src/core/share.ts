// Sharing a copy of a task or list (A22): text, a task file, or a calendar invite.
import { buildIcs } from './calendar';
import { whenLabel } from './dayparts';
import { newId } from './files';
import { parseTaskFile, serializeTask } from './frontmatter';
import type { Task } from './types';

export function shareText(t: Task): string {
  const when = t.due_date ? `${t.due_date} ${whenLabel(t)}`.trim() : '';
  const lines = [t.title];
  if (when) lines.push(`Due: ${when}`);
  if (t.subtasks.length) lines.push('', ...t.subtasks.map((s) => `${s.done ? '☑' : '☐'} ${s.text}`));
  if (t.notes.trim()) lines.push('', t.notes.trim());
  return lines.join('\n');
}

export function listText(name: string, tasks: Task[]): string {
  return [name, '', ...tasks.map((t) => `☐ ${t.title}${t.due_date ? ` (${`${t.due_date} ${whenLabel(t)}`.trim()})` : ''}`)].join('\n');
}

/** The real file, minus keys that only make sense on your devices. */
export function shareMarkdown(t: Task): string {
  return serializeTask({ ...t, reminder: null, rank: null, calendar_event: null, completed_at: null, assignee: 'self' });
}

export function listMarkdown(name: string, tasks: Task[]): string {
  return `# ${name}\n\n${tasks.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] ${t.title}${t.due_date ? ` (due ${t.due_date})` : ''}`).join('\n')}\n`;
}

export function shareIcs(t: Task): string | null {
  if (!t.due_date || !t.due_time) return null;
  return buildIcs([t], { scope: 'dated', calendarName: t.title });
}

export function shareFileName(t: Task, ext: 'md' | 'ics'): string {
  return `${t.title.replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Task'}.${ext}`;
}

/** A shared .md becomes a new task in the Inbox: fresh id, none of the sender's private keys. */
export function importShared(content: string, fileName: string): Task {
  const t = parseTaskFile(`/Inbox/${fileName}`, content, newId);
  return { ...t, id: newId(), status: 'todo', reminder: null, rank: null, calendar_event: null, completed_at: null, assignee: 'self' };
}

/** Very small .ics reader for an incoming invite: the first VEVENT's summary and start. */
export function parseIcsEvent(ics: string): { title: string; date: string; time: string | null; minutes: number } | null {
  const ev = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/.exec(ics.replace(/\r?\n[ \t]/g, ''));
  if (!ev) return null;
  const get = (k: string) => new RegExp(`^${k}[^:\\n]*:(.*)$`, 'm').exec(ev[1])?.[1]?.trim() ?? null;
  const title = (get('SUMMARY') ?? 'Event').replace(/\\([,;\\])/g, '$1').replace(/\\n/g, ' ');
  const start = get('DTSTART');
  const end = get('DTEND');
  if (!start) return null;
  const parse = (v: string) => {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?$/.exec(v);
    if (!m) return null;
    const d = m[4] ? (m[6] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])) : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])) : new Date(+m[1], +m[2] - 1, +m[3]);
    return { d, timed: !!m[4] };
  };
  const s = parse(start);
  if (!s) return null;
  const e = end ? parse(end) : null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    title,
    date: `${s.d.getFullYear()}-${pad(s.d.getMonth() + 1)}-${pad(s.d.getDate())}`,
    time: s.timed ? `${pad(s.d.getHours())}:${pad(s.d.getMinutes())}` : null,
    minutes: e ? Math.max(5, Math.round((e.d.getTime() - s.d.getTime()) / 60_000)) : 30,
  };
}
