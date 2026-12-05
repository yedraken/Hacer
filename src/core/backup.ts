// Self-contained Hacer backup & active file-sync format (.hacer.json).
// Stores every task, note, history log, journal, template and config file in one portable JSON file
// with per-file revisions and tombstones so two devices can actively sync and merge field-by-field.
import { crc32 } from './zip';

export interface BackupFileEntry {
  path: string;
  content: string;
  rev: string;
  serverModified: number;
}

export interface HacerBackup {
  format: 'hacer-backup';
  version: 1;
  updatedAt: number;
  files: Record<string, BackupFileEntry>; // keyed by lower-cased path
  deleted: Record<string, number>; // lower-cased path -> epoch ms
}

/** Deterministic content hash used as a lightweight file revision for local/file sync. */
export function contentRev(content: string): string {
  const bytes = new TextEncoder().encode(content);
  return `${bytes.length.toString(36)}-${crc32(bytes).toString(16).padStart(8, '0')}`;
}

export function normalizeSyncPath(p: string): string {
  const cleaned = p.replace(/\\/g, '/').replace(/\/+/g, '/').trim();
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export function emptyBackup(): HacerBackup {
  return { format: 'hacer-backup', version: 1, updatedAt: Date.now(), files: {}, deleted: {} };
}

export function buildBackup(files: { path: string; content: string; mtime?: number; rev?: string | null }[]): HacerBackup {
  const now = Date.now();
  const out: HacerBackup = { format: 'hacer-backup', version: 1, updatedAt: now, files: {}, deleted: {} };
  for (const f of files) {
    const path = normalizeSyncPath(f.path);
    out.files[path.toLowerCase()] = {
      path,
      content: f.content,
      rev: f.rev || contentRev(f.content),
      serverModified: f.mtime ?? now,
    };
  }
  return out;
}

export function serializeBackup(b: HacerBackup): string {
  return JSON.stringify(b, null, 2);
}

export function parseBackup(text: string): HacerBackup {
  const trimmed = text.trim();
  if (!trimmed) return emptyBackup();
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    throw new Error('This file is not valid JSON. Choose a .hacer.json backup file or a .zip export.');
  }
  if (!raw || typeof raw !== 'object') throw new Error('Invalid Hacer backup file.');
  const obj = raw as Record<string, unknown>;
  if (obj.format !== 'hacer-backup' || typeof obj.files !== 'object' || obj.files === null) {
    throw new Error('This JSON file is not a Hacer backup (missing format: "hacer-backup").');
  }
  const files: Record<string, BackupFileEntry> = {};
  for (const [k, v] of Object.entries(obj.files as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    if (typeof e.content !== 'string') continue;
    const path = normalizeSyncPath(typeof e.path === 'string' ? e.path : k);
    files[path.toLowerCase()] = {
      path,
      content: e.content,
      rev: typeof e.rev === 'string' && e.rev ? e.rev : contentRev(e.content),
      serverModified: typeof e.serverModified === 'number' ? e.serverModified : Date.now(),
    };
  }
  const deleted: Record<string, number> = {};
  if (obj.deleted && typeof obj.deleted === 'object') {
    for (const [k, v] of Object.entries(obj.deleted as Record<string, unknown>)) {
      if (typeof v === 'number') deleted[normalizeSyncPath(k).toLowerCase()] = v;
    }
  }
  return {
    format: 'hacer-backup',
    version: 1,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
    files,
    deleted,
  };
}
