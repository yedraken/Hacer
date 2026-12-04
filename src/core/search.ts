// Quick Find: instant, app-wide search over tasks, steps, notes, projects and tags.
// Pure and synchronous: an index is built once per change, and each keystroke is a cheap scan.
import type { Task } from './types';

export interface NoteDoc {
  path: string;
  title: string;
  body: string;
  project: string;
}

interface Entry {
  task: Task;
  title: string;
  words: string[];
  rest: string;
}

export interface SearchIndex {
  tasks: Entry[];
  notes: { note: NoteDoc; title: string; body: string }[];
  tags: { tag: string; count: number }[];
  projects: { name: string; low: string; count: number }[];
}

/** Lowercase, no accents: "Café" finds "cafe". */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function buildIndex(tasks: Task[], notes: NoteDoc[] = []): SearchIndex {
  const tagCount = new Map<string, number>();
  const projCount = new Map<string, number>();
  const entries = tasks.map((t) => {
    for (const g of t.tags) tagCount.set(g, (tagCount.get(g) ?? 0) + (t.status === 'done' ? 0 : 1));
    if (t.status !== 'done') projCount.set(t.project, (projCount.get(t.project) ?? 0) + 1);
    else if (!projCount.has(t.project)) projCount.set(t.project, 0);
    const title = fold(t.title);
    return {
      task: t,
      title,
      words: title.split(/[^\p{L}\p{N}]+/u).filter(Boolean),
      rest: fold([t.project, t.tags.map((g) => (g.startsWith('@') ? g : `#${g}`)).join(' '), t.custom_status ?? '', t.subtasks.map((s) => s.text).join(' '), t.notes].join(' \n ')),
    };
  });
  return {
    tasks: entries,
    notes: notes.map((n) => ({ note: n, title: fold(n.title), body: fold(n.body) })),
    tags: [...tagCount.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    projects: [...projCount.entries()].map(([name, count]) => ({ name, low: fold(name), count })).sort((a, b) => b.count - a.count),
  };
}

export interface TaskHit {
  task: Task;
  score: number;
  /** Where it matched when not in the title: "step: …", "note: …". */
  snippet: string | null;
}

export interface FindResult {
  /** "#err" / "@ka" typed: the tag the query is heading for. */
  tagQuery: string | null;
  tags: { tag: string; count: number }[];
  projects: { name: string; count: number }[];
  open: TaskHit[];
  done: TaskHit[];
  notes: NoteDoc[];
}

function snippetOf(t: Task, tokens: string[]): string | null {
  for (const s of t.subtasks) if (tokens.every((k) => fold(s.text).includes(k))) return `Step: ${s.text}`;
  if (t.notes) {
    const low = fold(t.notes);
    const i = low.indexOf(tokens[0]);
    if (i >= 0) return `${i > 30 ? '…' : ''}${t.notes.slice(Math.max(0, i - 30), i + 60).replace(/\s+/g, ' ').trim()}…`;
  }
  return null;
}

/**
 * Every word must match somewhere. Title matches beat everything; a word that starts a title word
 * beats one found inside a word; open tasks beat done ones. `tag` limits results to one tag.
 */
export function quickFind(ix: SearchIndex, query: string, opts: { tag?: string | null; limit?: number } = {}): FindResult {
  const limit = opts.limit ?? 40;
  const q = fold(query.trim());
  const tagM = /^([#@])(\S*)$/.exec(q) ?? /(?:^|\s)([#@])(\S*)$/.exec(q);
  const tagQuery = tagM ? (tagM[1] === '@' ? '@' : '') + tagM[2] : null;
  // Text part (without a half-typed #tag at the end).
  const text = tagM ? q.slice(0, tagM.index).trim() : q;
  const tokens = text.split(/\s+/).filter(Boolean);

  const tags = ix.tags
    .filter((t) => (tagQuery !== null ? fold(t.tag).startsWith(tagQuery) : tokens.length === 1 && tokens[0].length >= 2 && fold(t.tag.replace(/^@/, '')).startsWith(tokens[0])))
    .slice(0, 6);
  const projects = tokens.length ? ix.projects.filter((p) => tokens.every((k) => p.low.includes(k))).slice(0, 5) : [];

  const hits: TaskHit[] = [];
  if (tokens.length || opts.tag) {
    for (const e of ix.tasks) {
      if (opts.tag && !e.task.tags.includes(opts.tag)) continue;
      let score = 0;
      let inTitle = true;
      let ok = true;
      for (const k of tokens) {
        if (e.title.startsWith(k)) score += 100;
        else if (e.words.some((w) => w.startsWith(k))) score += 60;
        else if (e.title.includes(k)) score += 30;
        else if (e.rest.includes(k)) {
          score += 10;
          inTitle = false;
        } else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (e.task.status !== 'done') score += 15;
      if (e.task.due_date) score += 2;
      hits.push({ task: e.task, score, snippet: inTitle || !tokens.length ? null : snippetOf(e.task, tokens) });
    }
  }
  hits.sort((a, b) => b.score - a.score || (a.task.due_date ?? '9999').localeCompare(b.task.due_date ?? '9999') || a.task.title.localeCompare(b.task.title));
  const notes = tokens.length && !opts.tag ? ix.notes.filter((n) => tokens.every((k) => n.title.includes(k) || n.body.includes(k))).slice(0, 5).map((n) => n.note) : [];
  return {
    tagQuery,
    tags,
    projects,
    open: hits.filter((h) => h.task.status !== 'done').slice(0, limit),
    done: hits.filter((h) => h.task.status === 'done').slice(0, 10),
    notes,
  };
}
