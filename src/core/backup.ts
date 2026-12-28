// Self-contained Hacer backup & active file-sync format (.hacer.json).
// Stores every task, note, history log, journal, template and config file in one portable JSON file
// with per-file revisions and tombstones so two devices can actively sync and merge field-by-field.
import { isTaskContent } from './frontmatter';
import { crc32, unzip, zip } from './zip';

export interface BackupFileEntry {
  path: string;
  content: string;
  rev: string;
  serverModified: number;
  /** Sync file only: goes up with every save, so an older copy of the file put in its place can be told apart. */
  version?: number;
  /** Backups only: when the device last had the same version as the cloud, and that version if it has changed since. */
  syncedAt?: number;
  base?: string;
}

export interface HacerBackup {
  format: 'hacer-backup';
  version: 1;
  updatedAt: number;
  files: Record<string, BackupFileEntry>; // keyed by lower-cased path
  deleted: Record<string, number>; // lower-cased path -> epoch ms
  /** Which sync file this is; a copy of it keeps the same id. */
  id?: string;
}

/** Content standing in for an attachment that hasn't been downloaded to this device yet. */
export const LAZY_STUB_PREFIX = '__hacer_lazy__:';
export const isLazyStub = (content: string | null | undefined): boolean => typeof content === 'string' && content.startsWith(LAZY_STUB_PREFIX);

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

/** What a backup needs to know about a file on this device. */
export interface BackupSource {
  path: string;
  content: string;
  mtime?: number;
  rev?: string | null;
  dirty?: boolean;
  base?: string;
  syncedAt?: number;
}

/** Where a file's edits started from, so a merge on another device can tell old from changed. */
function lineage(f: BackupSource): Pick<BackupFileEntry, 'syncedAt' | 'base'> {
  return { ...(f.syncedAt ? { syncedAt: f.syncedAt } : {}), ...(f.base !== undefined && f.base !== f.content ? { base: f.base } : {}) };
}

export function buildBackup(files: BackupSource[]): HacerBackup {
  const now = Date.now();
  const out: HacerBackup = { format: 'hacer-backup', version: 1, updatedAt: now, files: {}, deleted: {} };
  for (const f of files) {
    const path = normalizeSyncPath(f.path);
    out.files[path.toLowerCase()] = {
      path,
      content: f.content,
      rev: f.rev || contentRev(f.content),
      serverModified: f.mtime ?? now,
      ...lineage(f),
    };
  }
  return out;
}

export function serializeBackup(b: HacerBackup): string {
  return JSON.stringify(b, null, 2);
}

/** Reads the shared sync file. An empty one is a new one; anything it can't read inside it is skipped. */
export function parseBackup(text: string): HacerBackup {
  return text.trim() ? parse(text, false) : emptyBackup();
}

function parse(text: string, strict: boolean): HacerBackup {
  const trimmed = text.trim();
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
    const e = (v ?? {}) as Record<string, unknown>;
    if (typeof e.content !== 'string') {
      if (strict) throw new BackupError(`This backup is damaged: “${k}” has no contents.`);
      continue;
    }
    const path = normalizeSyncPath(typeof e.path === 'string' ? e.path : k);
    files[path.toLowerCase()] = {
      path,
      content: e.content,
      rev: typeof e.rev === 'string' && e.rev ? e.rev : contentRev(e.content),
      serverModified: typeof e.serverModified === 'number' ? e.serverModified : strict ? 0 : Date.now(),
      ...(typeof e.version === 'number' ? { version: e.version } : {}),
      ...(typeof e.syncedAt === 'number' ? { syncedAt: e.syncedAt } : {}),
      ...(typeof e.base === 'string' ? { base: e.base } : {}),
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
    ...(typeof obj.id === 'string' && obj.id ? { id: obj.id } : {}),
  };
}

// ---------- backups you make and restore by hand ----------

/** The chosen file can't be used. Nothing has been changed. */
export class BackupError extends Error {}

/** One file from a backup, checked. */
export interface BackupItem {
  path: string;
  content: string;
  /** When it last changed; 0 = the backup doesn't say. */
  mtime: number;
  rev?: string;
  syncedAt?: number;
  base?: string;
}

export interface BackupInput {
  name: string;
  bytes?: Uint8Array;
  text?: string;
}

/** Says what's in a .zip export (so one with files missing is noticed) and where each file's edits started from. */
const MANIFEST = '/_hacer-backup.json';
interface Manifest {
  format: 'hacer-backup-zip';
  version: 1;
  files: Record<string, { crc: number; mtime?: number; rev?: string; syncedAt?: number; base?: string }>;
}
const crcOf = (s: string) => crc32(new TextEncoder().encode(s));

export function buildBackupZip(files: BackupSource[]): Uint8Array {
  const manifest: Manifest = { format: 'hacer-backup-zip', version: 1, files: {} };
  for (const f of files) manifest.files[normalizeSyncPath(f.path)] = { crc: crcOf(f.content), ...(f.mtime ? { mtime: f.mtime } : {}), ...(f.rev ? { rev: f.rev } : {}), ...lineage(f) };
  return zip([...files.map((f) => ({ name: f.path, content: f.content, mtime: f.mtime })), { name: MANIFEST, content: JSON.stringify(manifest), mtime: Date.now() }]);
}

/** A kind of file Hacer keeps. Anything else in an archive (a readme, .DS_Store) is left out. */
export function isHacerPath(path: string): boolean {
  const l = path.toLowerCase();
  if (l.split('/').some((x) => x === '..' || x === '__macosx')) return false;
  return (
    l.endsWith('.md') ||
    l.endsWith('/_project.yaml') ||
    l === '/_trash/_index.json' ||
    (l.startsWith('/_history/') && l.endsWith('.jsonl')) ||
    (l.startsWith('/_config/') && /\.(json|ya?ml)$/.test(l)) ||
    (l.startsWith('/_attachments/') && l.endsWith('.b64')) ||
    (l.startsWith('/private_notes/') && (l.endsWith('.md.enc') || l.endsWith('/_vault.json')))
  );
}

/** Sure to be Hacer's own, not just any Markdown file. */
const isOurs = (f: BackupItem) => (f.path.toLowerCase().endsWith('.md') ? isTaskContent(f.content) || /^\/(journals|templates|_trash|_archive|events)\/|\/_goal\.md$/i.test(f.path) : true);

/**
 * Reads a whole .hacer.json or .zip backup and checks it before anything is written. Throws BackupError
 * for a blank, damaged, incomplete or unrelated file.
 */
export async function readBackup(input: BackupInput): Promise<{ items: BackupItem[]; ignored: number }> {
  const isZip = input.bytes ? input.bytes[0] === 0x50 && input.bytes[1] === 0x4b : false;
  let all: BackupItem[];
  if (isZip) {
    let entries: Awaited<ReturnType<typeof unzip>>;
    try {
      entries = await unzip(input.bytes!);
    } catch (e) {
      throw new BackupError(`This .zip is damaged or incomplete (${e instanceof Error ? e.message : String(e)}).`);
    }
    const listed = readManifest(entries.find((e) => e.name.toLowerCase() === MANIFEST)?.content);
    all = entries.filter((e) => e.name.toLowerCase() !== MANIFEST).map((e) => ({ path: normalizeSyncPath(e.name), content: e.content, mtime: e.mtime ?? 0 }));
    if (listed) {
      const have = new Map(all.map((f) => [f.path, f]));
      const missing = Object.keys(listed.files).filter((p) => !have.has(p));
      if (missing.length) throw new BackupError(`This .zip is incomplete: ${missing.length === 1 ? 'a file is' : `${missing.length} files are`} missing (${missing[0]}).`);
      all = all.map((f) => {
        const m = listed.files[f.path];
        // Edited by hand since: we no longer know what it was made from.
        return m && crcOf(f.content) === m.crc ? { path: f.path, content: f.content, mtime: m.mtime ?? f.mtime, rev: m.rev, syncedAt: m.syncedAt, base: m.base } : f;
      });
    }
  } else {
    const text = input.text ?? new TextDecoder().decode(input.bytes ?? new Uint8Array());
    if (!text.trim()) throw new BackupError('This file is empty, so there’s nothing to restore.');
    let parsed: HacerBackup;
    try {
      parsed = parse(text, true);
    } catch (e) {
      throw e instanceof BackupError ? e : new BackupError(e instanceof Error ? e.message : String(e));
    }
    all = Object.values(parsed.files).map((f) => ({ path: f.path, content: f.content, mtime: f.serverModified, rev: f.rev, syncedAt: f.syncedAt, base: f.base }));
  }
  const items = new Map<string, BackupItem>();
  for (const f of all) {
    if (!isHacerPath(f.path)) continue;
    const twin = items.get(f.path.toLowerCase());
    // Two spellings of one path: the one that changed last.
    if (!twin || f.mtime >= twin.mtime) items.set(f.path.toLowerCase(), f);
  }
  const list = [...items.values()];
  if (!list.length) throw new BackupError(all.length ? 'There are no Hacer files in this one. Choose a .hacer.json backup or a .zip exported from Hacer.' : 'This backup has no files in it.');
  if (!list.some(isOurs)) throw new BackupError('This doesn’t look like a Hacer backup. Choose a .hacer.json backup or a .zip exported from Hacer.');
  return { items: list, ignored: all.length - list.length };
}

function readManifest(text: string | undefined): Manifest | null {
  if (text === undefined) return null;
  try {
    const m = JSON.parse(text) as Manifest;
    if (m.format === 'hacer-backup-zip' && m.files && typeof m.files === 'object') return m;
  } catch {
    /* damaged */
  }
  throw new BackupError('This .zip is damaged: its list of files can’t be read.');
}
