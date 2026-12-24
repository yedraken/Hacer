// Folder layout (schema v3): /Inbox, /Projects/<name>, /Incubator, /Templates/<name>,
// /Inbox_Drops, /_Trash, /_history, /_Archive. Project folders made before v3 sit at the root
// (/Work/...) and are read as projects until the one-time migration moves them under /Projects.
import { ARCHIVE, DROPS, EVENTS, HISTORY, INBOX, INCUBATOR, JOURNALS, PROJECTS, TEMPLATES, TRASH } from './types';

export type Area = 'inbox' | 'project' | 'incubator' | 'templates' | 'drops' | 'trash' | 'history' | 'archive' | 'journals' | 'events' | 'private' | 'system' | 'legacy';

const lowerFirst = (path: string) => path.replace(/^\/+/, '').split('/')[0]?.toLowerCase() ?? '';

export function areaOf(path: string): Area {
  const parts = path.replace(/^\/+/, '').split('/');
  const first = parts[0].toLowerCase();
  if (parts.length === 1) return 'system'; // files at the root (calendar.ics, crypto config)
  if (first === INBOX.toLowerCase()) return 'inbox';
  if (first === PROJECTS.toLowerCase()) return 'project';
  if (first === INCUBATOR.toLowerCase()) return 'incubator';
  if (first === TEMPLATES.toLowerCase()) return 'templates';
  if (first === DROPS.toLowerCase()) return 'drops';
  if (first === TRASH.toLowerCase()) return 'trash';
  if (first === HISTORY.toLowerCase()) return 'history';
  if (first === ARCHIVE.toLowerCase()) return 'archive';
  if (first === JOURNALS.toLowerCase()) return 'journals';
  if (first === EVENTS.toLowerCase()) return 'events';
  if (first === 'drop_folder') return 'drops';
  if (first === 'private_notes') return 'private'; // S32: encrypted scratchpad, never tasks // D26: also accepted
  if (first.startsWith('_') || first.startsWith('.')) return 'system';
  return 'legacy';
}

/** Logical project of a file: "Inbox", "Work/Clients", "Incubator", "Incubator/Trip". */
export function projectOf(path: string): string {
  const parts = path.replace(/^\/+/, '').split('/');
  parts.pop();
  if (!parts.length) return INBOX;
  if (parts[0].toLowerCase() === PROJECTS.toLowerCase()) return parts.slice(1).join('/') || INBOX;
  if (parts[0].toLowerCase() === INBOX.toLowerCase()) return INBOX;
  if (parts[0].toLowerCase() === ARCHIVE.toLowerCase()) return parts.slice(1).join('/') || INBOX;
  return parts.join('/');
}

/** Folder (with leading slash, no trailing) where a logical project's files live. */
export function folderFor(project: string): string {
  const p = project.replace(/^\/+|\/+$/g, '');
  if (!p || p.toLowerCase() === INBOX.toLowerCase()) return `/${INBOX}`;
  const first = p.split('/')[0].toLowerCase();
  if (first === INCUBATOR.toLowerCase() || first === TEMPLATES.toLowerCase() || first.startsWith('_')) return `/${p}`;
  return `/${PROJECTS}/${p}`;
}

/** Task queries (lists, Today, digest, widgets, counts) only see these files. */
export function isActiveTaskPath(path: string): boolean {
  if (!path.toLowerCase().endsWith('.md')) return false;
  const a = areaOf(path);
  return a === 'inbox' || a === 'project' || a === 'legacy';
}

/** Someday/maybe vault (A18). */
export const isIncubatorPath = (path: string) => areaOf(path) === 'incubator' && path.toLowerCase().endsWith('.md');
export const isTemplatePath = (path: string) => areaOf(path) === 'templates';
export const isProjectFolderName = (name: string) => !!name && !['inbox', 'projects', 'incubator', 'templates', 'inbox_drops', 'drop_folder', 'private_notes', 'journals', 'events'].includes(name.toLowerCase()) && !name.startsWith('_') && !name.startsWith('.');

/** Where a legacy root project file moves to under /Projects. Null if it's not a legacy path. */
export function migratedPath(path: string): string | null {
  return areaOf(path) === 'legacy' ? `/${PROJECTS}${path.startsWith('/') ? '' : '/'}${path}` : null;
}

const plainName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The project you mean: "+work" is your "Work", and "+Learn-guitar" is "Learn guitar" (a + name can't have
 * spaces). Level by level, so "+work/new" goes in "Work". A name you don't have yet comes back as it is.
 */
export function matchProject(name: string, projects: string[]): string {
  if (projects.includes(name)) return name;
  const known = new Set<string>();
  for (const p of projects) p.split('/').forEach((_, i, all) => known.add(all.slice(0, i + 1).join('/')));
  const list = [...known];
  let at = '';
  for (const part of name.split('/')) {
    const here = list.filter((p) => (at ? p.startsWith(`${at}/`) && !p.slice(at.length + 1).includes('/') : !p.includes('/')));
    const last = (p: string) => p.slice(at ? at.length + 1 : 0);
    const hit = here.find((p) => last(p) === part) ?? here.find((p) => last(p).toLowerCase() === part.toLowerCase()) ?? here.find((p) => plainName(part) && plainName(last(p)) === plainName(part));
    at = hit ?? (at ? `${at}/${part}` : part);
  }
  return at;
}

/** How to type a project after "+": "Learn guitar" → "Learn-guitar". Null if it can't be (starts with a digit or emoji). */
export function projectToken(name: string): string | null {
  const t = name.replace(/[^\p{L}\p{N}_/-]+/gu, '-').replace(/-*\/-*/g, '/').replace(/^-+|-+$/g, '');
  return /^\p{L}/u.test(t) ? t : null;
}

export { lowerFirst };
