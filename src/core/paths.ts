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
export const isProjectFolderName = (name: string) => !!name && !['inbox', 'projects', 'incubator', 'templates', 'inbox_drops', 'private_notes'].includes(name.toLowerCase()) && !name.startsWith('_') && !name.startsWith('.');

/** Where a legacy root project file moves to under /Projects. Null if it's not a legacy path. */
export function migratedPath(path: string): string | null {
  return areaOf(path) === 'legacy' ? `/${PROJECTS}${path.startsWith('/') ? '' : '/'}${path}` : null;
}

export { lowerFirst };
