// Synced taxonomy & saved-view config (/_config/taxonomy.json).
// Pure helpers so Mirror can merge concurrent edits from two devices without losing items.
import { contextKey } from './contexts';
import type { Context } from './planner';
import { CATEGORIES } from './types';

export const TAXONOMY_PATH = '/_config/taxonomy.json';

export interface SavedView {
  id: string;
  name: string;
  query: string;
  tag?: string | null;
  pinned?: boolean;
}

export interface SyncedTaxonomy {
  v: 1;
  updatedAt: number;
  categories: string[];
  contexts: Context[];
  savedViews: SavedView[];
}

export const isTaxonomyPath = (p: string): boolean => p.toLowerCase() === TAXONOMY_PATH;

function cleanCategories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...CATEGORIES];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string') continue;
    const n = x.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out.length ? out : [...CATEGORIES];
}

function cleanContexts(raw: unknown): Context[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Context[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim().replace(/^@+/, '').slice(0, 40) : '';
    const key = contextKey(name);
    if (!name || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      ...(o.kind === 'place' || o.kind === 'list' ? { kind: o.kind } : {}),
      mutedProjects: Array.isArray(o.mutedProjects) ? o.mutedProjects.filter((v): v is string => typeof v === 'string') : [],
      mutedTags: Array.isArray(o.mutedTags) ? o.mutedTags.filter((v): v is string => typeof v === 'string') : [],
    });
  }
  return out;
}

function cleanSavedViews(raw: unknown): SavedView[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedView[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 40) : '';
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 50) : '';
    const query = typeof o.query === 'string' ? o.query.trim().slice(0, 200) : '';
    const tag = typeof o.tag === 'string' && o.tag.trim() ? o.tag.trim().slice(0, 50) : null;
    if (!id || !name || (!query && !tag) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, query, tag, pinned: o.pinned !== false });
  }
  return out.slice(0, 30);
}

export function parseTaxonomy(raw: string): SyncedTaxonomy | null {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object') return null;
    return {
      v: 1,
      updatedAt: typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : 0,
      categories: cleanCategories(o.categories),
      contexts: cleanContexts(o.contexts),
      savedViews: cleanSavedViews(o.savedViews),
    };
  } catch {
    return null;
  }
}

export function serializeTaxonomy(t: Pick<SyncedTaxonomy, 'categories' | 'contexts' | 'savedViews'> & { updatedAt?: number }): string {
  const payload: SyncedTaxonomy = {
    v: 1,
    updatedAt: t.updatedAt ?? Date.now(),
    categories: cleanCategories(t.categories),
    contexts: cleanContexts(t.contexts),
    savedViews: cleanSavedViews(t.savedViews),
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

/** Stable fingerprint ignoring updatedAt so unchanged content doesn't trigger extra writes. */
export function taxonomyFingerprint(t: Pick<SyncedTaxonomy, 'categories' | 'contexts' | 'savedViews'>): string {
  return JSON.stringify({
    categories: cleanCategories(t.categories),
    contexts: cleanContexts(t.contexts),
    savedViews: cleanSavedViews(t.savedViews),
  });
}

/**
 * Merge two taxonomy files after a sync conflict: the newer edit's removals win,
 * while items unique to the older file that aren't in the default set are preserved
 * only when timestamps match closely; otherwise newer timestamp wins cleanly.
 */
export function mergeTaxonomy(theirsRaw: string, mineRaw: string): string {
  const theirs = parseTaxonomy(theirsRaw);
  const mine = parseTaxonomy(mineRaw);
  if (!theirs) return mineRaw;
  if (!mine) return theirsRaw;
  const newer = mine.updatedAt >= theirs.updatedAt ? mine : theirs;
  const older = mine.updatedAt >= theirs.updatedAt ? theirs : mine;
  // If edited within 2 minutes of each other on two devices, union additions so neither device's new item vanishes.
  if (Math.abs(mine.updatedAt - theirs.updatedAt) <= 120_000) {
    const cats = cleanCategories([...newer.categories, ...older.categories]);
    const ctxMap = new Map<string, Context>();
    for (const c of older.contexts) ctxMap.set(contextKey(c.name), c);
    for (const c of newer.contexts) ctxMap.set(contextKey(c.name), c);
    const viewMap = new Map<string, SavedView>();
    for (const v of older.savedViews) viewMap.set(v.id, v);
    for (const v of newer.savedViews) viewMap.set(v.id, v);
    return serializeTaxonomy({
      updatedAt: Math.max(mine.updatedAt, theirs.updatedAt),
      categories: cats,
      contexts: [...ctxMap.values()],
      savedViews: [...viewMap.values()],
    });
  }
  return serializeTaxonomy(newer);
}
