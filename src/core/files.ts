// File naming and new-task construction.
import { serializeTask } from './frontmatter';
import { normalizeTitle } from './normalize';
import { folderFor } from './paths';
import { INBOX, type Source, type SubTask, type Task, type TriageResult } from './types';

/**
 * Task id = creation time (ms, base36, 9 chars) + 6 random hex chars, e.g. "mic4x2k1q3f9a1c".
 * The spec's YAML has no "created" key, so the id carries it; see createdAt().
 */
export function newId(now: number = Date.now()): string {
  const b = new Uint8Array(3);
  globalThis.crypto.getRandomValues(b);
  return now.toString(36).padStart(9, '0') + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const MIN_TIME = Date.UTC(2020, 0, 1);

/** Creation time from an id made by newId(); null for ids from elsewhere. */
export function createdAt(id: string, now: number = Date.now()): Date | null {
  const m = /^([0-9a-z]{9})[0-9a-f]{6}(?:-(?:\d{8}|\d{4}W\d{2}))?$/.exec(id);
  if (!m) return null;
  const ms = parseInt(m[1], 36);
  return ms >= MIN_TIME && ms <= now + 86_400_000 ? new Date(ms) : null;
}

export function agoLabel(from: Date, now: Date = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 14) return d === 1 ? 'yesterday' : `${d} days ago`;
  const w = Math.round(d / 7);
  if (d < 60) return `${w} weeks ago`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `${mo} months ago` : `${Math.round(d / 365)} y ago`;
}

/** Safe on Windows, Android and Dropbox: no <>:"/\|?* or control chars, no trailing dot/space. */
export function fileStem(title: string, max = 60): string {
  let s = title
    .replace(/[<>:"/\\|?*\u0000-\u001f#%]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    s = cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut;
  }
  s = s.replace(/[. ]+$/, '');
  return s || 'Task';
}

export function cleanProject(p: string): string {
  const parts = p
    .split('/')
    .map((x) => fileStem(x, 40))
    .filter((x) => x && x !== '.' && x !== '..');
  return parts.join('/') || INBOX;
}

/** "/Inbox/Call Dave.md", "/Projects/Work/Deck.md", or "… (2).md" when taken (case-insensitive). */
export function uniquePath(project: string, title: string, taken: Set<string>): string {
  const base = `${folderFor(cleanProject(project))}/${fileStem(title)}`;
  let path = `${base}.md`;
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base} (${n}).md`;
  return path;
}

export function buildTask(raw: string, triage: TriageResult, opts: { project?: string; taken: Set<string>; source: Source; nameById?: boolean }): { task: Task; content: string } | null {
  const title = normalizeTitle(raw);
  if (!title) return null;
  const project = cleanProject(opts.project ?? INBOX);
  const id = newId();
  // With sync encryption on, file names are ids so titles don't show in the cloud folder.
  const path = uniquePath(project, opts.nameById ? id : title, opts.taken);
  const subtasks: SubTask[] = [];
  const notes = opts.source === 'share' || opts.source === 'drop' ? (raw.trim() !== title ? raw.trim() : '') : '';
  const task: Task = {
    id,
    title,
    status: 'todo',
    estimated_minutes: triage.estimated_minutes,
    urgency_score: triage.urgency_score,
    category: triage.category,
    tags: triage.tags,
    due_date: null,
    assignee: 'self',
    path,
    project,
    notes,
    subtasks,
  };
  return { task, content: serializeTask(task) };
}
