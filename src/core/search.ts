// Quick Find: instant, app-wide search over tasks, steps, notes, projects and tags.
// Pure and synchronous: an index is built once per change, and each keystroke is a cheap scan.
import { currentWeek, ymd } from './dates';
import { isDeferred, isStarred } from './planner';
import type { SavedView } from './taxonomy';
import type { Energy, Task } from './types';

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
  projects: { name: string; low: string; text: string; count: number }[];
}

/** Lowercase, no accents: "Café" finds "cafe". */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** `projects`: ones to find even with no tasks, with other words to find them by (a goal's log). */
export function buildIndex(tasks: Task[], notes: NoteDoc[] = [], projects: { name: string; text?: string }[] = []): SearchIndex {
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
      rest: fold([t.project, t.category, t.tags.map((g) => (g.startsWith('@') ? g : `#${g}`)).join(' '), t.custom_status ?? '', t.subtasks.map((s) => s.text).join(' '), t.notes].join(' \n ')),
    };
  });
  const extra = new Map<string, string>();
  for (const p of projects) {
    if (!projCount.has(p.name)) projCount.set(p.name, 0);
    if (p.text) extra.set(p.name, fold(p.text));
  }
  return {
    tasks: entries,
    notes: notes.map((n) => ({ note: n, title: fold(n.title), body: fold(n.body) })),
    tags: [...tagCount.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    projects: [...projCount.entries()].map(([name, count]) => ({ name, low: fold(name), text: extra.get(name) ?? '', count })).sort((a, b) => b.count - a.count),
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

interface ParsedFilters {
  energy: Energy | null;
  maxMin: number | null;
  minMin: number | null;
  category: string | null;
  inKind: 'overdue' | 'today' | 'week' | 'waiting' | 'deferred' | 'starred' | null;
  reqTags: string[];
  words: string[];
}

function parseQueryFilters(tokens: string[]): ParsedFilters {
  const f: ParsedFilters = { energy: null, maxMin: null, minMin: null, category: null, inKind: null, reqTags: [], words: [] };
  for (const k of tokens) {
    let m: RegExpExecArray | null;
    if ((m = /^energy:(low|medium|high)$/.exec(k))) {
      f.energy = m[1] as Energy;
    } else if ((m = /^(<=|<|>=|>)(\d{1,3})m?$/.exec(k))) {
      const n = +m[2];
      if (m[1] === '<=') f.maxMin = n;
      else if (m[1] === '<') f.maxMin = n - 1;
      else if (m[1] === '>=') f.minMin = n;
      else f.minMin = n + 1;
    } else if ((m = /^(?:cat|category):(.+)$/.exec(k))) {
      f.category = m[1];
    } else if ((m = /^(?:in|is):(overdue|today|week|waiting|deferred|starred)$/.exec(k))) {
      f.inKind = m[1] as ParsedFilters['inKind'];
    } else if (/^[#@]\S+$/.test(k)) {
      f.reqTags.push(k.startsWith('@') ? k : k.slice(1));
    } else {
      f.words.push(k);
    }
  }
  return f;
}

function matchesStructured(t: Task, f: ParsedFilters, now: Date): boolean {
  if (f.energy && (t.energy_level ?? 'medium') !== f.energy) return false;
  if (f.maxMin !== null && t.estimated_minutes > f.maxMin) return false;
  if (f.minMin !== null && t.estimated_minutes < f.minMin) return false;
  if (f.category && fold(t.category) !== f.category) return false;
  for (const tag of f.reqTags) {
    if (!t.tags.some((g) => fold(g) === tag)) return false;
  }
  if (f.inKind) {
    const today = ymd(now);
    const curW = currentWeek(now);
    switch (f.inKind) {
      case 'overdue':
        if (t.status === 'done' || isDeferred(t, now)) return false;
        if (!((t.due_date && t.due_date < today) || (!t.due_date && t.due_week && t.due_week < curW))) return false;
        break;
      case 'today':
        if (t.status === 'done' || isDeferred(t, now) || !t.due_date || t.due_date > today) return false;
        break;
      case 'week':
        if (t.status === 'done' || isDeferred(t, now)) return false;
        if (!((!t.due_date && t.due_week && t.due_week <= curW) || (t.due_date && t.due_date >= today))) return false;
        if (t.due_date) {
          const d = new Date(`${t.due_date}T00:00:00`);
          if (currentWeek(d) !== curW) return false;
        }
        break;
      case 'waiting':
        if (t.status === 'done') return false;
        if (!(t.tags.includes('waiting') || t.subtasks.some((s) => !s.done && /⏳$/.test(s.text)))) return false;
        break;
      case 'deferred':
        if (!isDeferred(t, now)) return false;
        break;
      case 'starred':
        if (t.status === 'done' || !isStarred(t)) return false;
        break;
    }
  }
  return true;
}

function hasStructured(f: ParsedFilters): boolean {
  return !!(f.energy || f.maxMin !== null || f.minMin !== null || f.category || f.inKind || f.reqTags.length);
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
 * Supports structured tokens: `energy:low`, `<=15m`, `cat:home`, `in:week|waiting|overdue|deferred|today|starred`, `#tag`, `@ctx`.
 */
export function quickFind(ix: SearchIndex, query: string, opts: { tag?: string | null; limit?: number; now?: Date } = {}): FindResult {
  const limit = opts.limit ?? 40;
  const now = opts.now ?? new Date();
  const q = fold(query.trim());
  const tagM = /^([#@])(\S*)$/.exec(q) ?? /(?:^|\s)([#@])(\S*)$/.exec(q);
  const tagQuery = tagM ? (tagM[1] === '@' ? '@' : '') + tagM[2] : null;
  // Text part (without a half-typed #tag at the end, unless it is an exact existing tag used alongside other filters).
  const rawTokens = q.split(/\s+/).filter(Boolean);
  const trailingIsExactTag = tagQuery !== null && rawTokens.length > 1 && ix.tags.some((t) => fold(t.tag) === tagQuery);
  const text = tagM && !trailingIsExactTag ? q.slice(0, tagM.index).trim() : q;
  const parsed = parseQueryFilters(text.split(/\s+/).filter(Boolean));
  const tokens = parsed.words;
  const structured = hasStructured(parsed);

  const tags = ix.tags
    .filter((t) => (tagQuery !== null ? fold(t.tag).startsWith(tagQuery) : tokens.length === 1 && tokens[0].length >= 2 && fold(t.tag.replace(/^@/, '')).startsWith(tokens[0])))
    .slice(0, 6);
  const projects = tokens.length && !structured ? ix.projects
        .filter((p) => tokens.every((k) => p.low.includes(k) || p.text.includes(k)))
        .sort((a, b) => Number(tokens.every((k) => b.low.includes(k))) - Number(tokens.every((k) => a.low.includes(k))))
        .slice(0, 5) : [];

  const hits: TaskHit[] = [];
  if (tokens.length || opts.tag || structured) {
    for (const e of ix.tasks) {
      if (opts.tag && !e.task.tags.includes(opts.tag)) continue;
      if (structured && !matchesStructured(e.task, parsed, now)) continue;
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
  const notes = tokens.length && !opts.tag && !structured ? ix.notes.filter((n) => tokens.every((k) => n.title.includes(k) || n.body.includes(k))).slice(0, 5).map((n) => n.note) : [];
  return {
    tagQuery: trailingIsExactTag ? null : tagQuery,
    tags: trailingIsExactTag ? [] : tags,
    projects,
    open: hits.filter((h) => h.task.status !== 'done').slice(0, limit),
    done: hits.filter((h) => h.task.status === 'done').slice(0, 10),
    notes,
  };
}

/** Evaluates a saved Smart View against open tasks (supports all structured filters + tags + text). */
export function matchSavedView(tasks: Task[], view: Pick<SavedView, 'query' | 'tag'>, now = new Date()): Task[] {
  const ix = buildIndex(tasks.filter((t) => t.status !== 'done'));
  const q = fold(view.query.trim());
  const parsed = parseQueryFilters(q.split(/\s+/).filter(Boolean));
  const structured = hasStructured(parsed);
  if (!parsed.words.length && !structured && !view.tag) return [];
  const out: Task[] = [];
  for (const e of ix.tasks) {
    if (view.tag && !e.task.tags.includes(view.tag)) continue;
    if (structured && !matchesStructured(e.task, parsed, now)) continue;
    if (parsed.words.length && !parsed.words.every((k) => e.title.includes(k) || e.rest.includes(k))) continue;
    out.push(e.task);
  }
  return out;
}

