// Backups you make by hand: every file on this device as one .hacer.json or .zip. Attachments that are still
// only placeholders are downloaded first, and if any can't be, the backup says it's incomplete.
import { platform } from '../adapters/platform';
import { buildBackup, buildBackupZip, serializeBackup } from '../core';
import { localDb } from '../storage/db';
import type { FileStore } from '../storage/repo';
import type { Mirror } from '../sync/mirror';
import { syncLog } from '../sync/syncLog';

export type BackupKind = 'json' | 'zip';

export interface BackupExport {
  name: string;
  data: Uint8Array;
  count: number;
  /** Attachments that couldn't be downloaded, so the backup only has their names. */
  missing: string[];
  /** Everything the cloud had was brought in first (or there's no cloud). */
  upToDate: boolean;
}

/** Fine to erase the originals after this one. */
export const isComplete = (e: Pick<BackupExport, 'missing' | 'upToDate'>): boolean => !e.missing.length && e.upToDate;

type Source = Pick<Mirror, 'fetchAttachments' | 'sync' | 'lastSync'> & { adapter: { isConnected(): Promise<boolean> } };

/** `everything`: bring in what's new in the cloud first, for a backup made before erasing it. */
export async function makeBackup(kind: BackupKind, mirror: Source | null, opts: { files?: FileStore; everything?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<BackupExport> {
  const store = opts.files ?? localDb.files;
  let upToDate = true;
  if (opts.everything && mirror && (await mirror.adapter.isConnected().catch(() => true))) {
    const started = Date.now();
    await mirror.sync();
    upToDate = ((await mirror.lastSync()) ?? 0) >= started;
  }
  const missing = mirror ? await mirror.fetchAttachments(opts.onProgress) : [];
  const files = (await store.all()).filter((f) => !f.deleted);
  const date = new Date().toISOString().slice(0, 10);
  const part = missing.length ? ' (incomplete)' : '';
  const name = kind === 'zip' ? `Hacer export ${date}${part}.zip` : `Hacer-backup-${date}${part}.hacer.json`;
  const data = kind === 'zip' ? buildBackupZip(files) : new TextEncoder().encode(serializeBackup(buildBackup(files)));
  syncLog.info('Backup File', 'export', `Made backup "${name}" (${files.length} files${missing.length ? `, ${missing.length} attachments missing` : ''})`);
  return { name, data, count: files.length, missing, upToDate };
}

/** Hand it to the user: the share sheet on Android, a download elsewhere. */
export async function saveBackup(b: BackupExport): Promise<void> {
  const mime = b.name.endsWith('.zip') ? 'application/zip' : 'application/json';
  if (platform === 'capacitor') {
    let bin = '';
    for (let i = 0; i < b.data.length; i += 0x8000) bin += String.fromCharCode(...b.data.subarray(i, i + 0x8000));
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.shareFile({ name: b.name, mime, content: btoa(bin), encoding: 'base64' });
    return;
  }
  const url = URL.createObjectURL(new Blob([b.data as BlobPart], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: b.name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "3 attachments couldn’t be downloaded, so this backup is incomplete." */
export function backupProblem(b: Pick<BackupExport, 'missing' | 'upToDate'>): string | null {
  const parts = [
    b.missing.length ? `${b.missing.length === 1 ? 'An attachment' : `${b.missing.length} attachments`} couldn’t be downloaded (${b.missing.slice(0, 3).map((p) => p.split('/').pop()!.replace(/\.b64$/i, '')).join(', ')}${b.missing.length > 3 ? '…' : ''})` : null,
    b.upToDate ? null : 'the latest changes couldn’t be brought in from the cloud',
  ].filter((x): x is string => !!x);
  if (!parts.length) return null;
  const s = parts.join(', and ');
  return `${s[0].toUpperCase()}${s.slice(1)}, so this backup is incomplete. Get back online and try again.`;
}
