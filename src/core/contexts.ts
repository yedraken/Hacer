// @lists: "@home", "@errands", "@kate". Anything after @ becomes a list you can filter by.
// Places (home, work, errands… and any you add) show their own tasks plus tasks that can be done
// anywhere. People and other lists (@kate) show only their own tasks.
import type { Task } from './types';

export const CONTEXT_WORDS = ['home', 'work', 'office', 'out', 'errands', 'errand', 'phone', 'calls', 'computer', 'laptop', 'online', 'email', 'anywhere', 'shop', 'shops', 'shopping', 'town', 'gym', 'car', 'garden', 'school', 'uni', 'commute', 'desk', 'outside', 'kitchen', 'garage'];

let places: string[] = [];
let lists: string[] = [];

/** The app tells the parser which contexts the user has (Settings → Contexts). Plain names are places. */
export function registerContexts(all: (string | { name: string; kind?: 'place' | 'list' })[]): void {
  const norm = all.map((c) => (typeof c === 'string' ? { name: c } : c));
  places = norm.filter((c) => c.kind !== 'list').map((c) => contextKey(c.name));
  lists = norm.filter((c) => c.kind === 'list').map((c) => contextKey(c.name));
}

export const contextKey = (name: string) => name.toLowerCase().replace(/^@/, '').replace(/\s+/g, '-');
export const contextTag = (name: string) => `@${contextKey(name)}`;
/** A place: its list also shows tasks with no place, and hides other places' tasks. */
export const isPlaceContext = (name: string) => {
  const k = contextKey(name);
  if (lists.includes(k)) return false;
  return places.includes(k) || CONTEXT_WORDS.includes(k);
};
/** Any list the user has (place or not): "@it" is kept out of task titles wherever it's written. */
export const isKnownContext = (name: string) => isPlaceContext(name) || lists.includes(contextKey(name));

/** Places that sit inside a wider one: being "out" covers errands and the shops. */
const COVERS: Record<string, string[]> = {
  out: ['errands', 'errand', 'shop', 'shops', 'shopping', 'town', 'car', 'gym', 'commute', 'outside'],
  work: ['office', 'desk'],
  office: ['work', 'desk'],
  computer: ['laptop', 'online', 'email', 'desk'],
  laptop: ['computer', 'online', 'email'],
  phone: ['calls'],
  calls: ['phone'],
  home: ['kitchen', 'garden', 'garage'],
  errands: ['errand', 'shop', 'shops', 'shopping', 'town'],
};

/** Does this task belong in the list "name"? */
export function inContext(t: Task, name: string): boolean {
  const k = contextKey(name);
  if (t.tags.includes(contextTag(k)) || (COVERS[k] ?? []).some((c) => t.tags.includes(`@${c}`))) return true;
  if (!isPlaceContext(name)) return false;
  // Not tied to any place: it can be done anywhere.
  return !t.tags.some((g) => g.startsWith('@') && isPlaceContext(g));
}

/** Lists in use: every @tag on open tasks, most used first. */
export function contextsInUse(tasks: Task[]): { tag: string; name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const t of tasks) if (t.status !== 'done') for (const g of t.tags) if (g.startsWith('@')) m.set(g, (m.get(g) ?? 0) + 1);
  return [...m.entries()].map(([tag, count]) => ({ tag, name: tag.slice(1), count })).sort((a, b) => b.count - a.count);
}
