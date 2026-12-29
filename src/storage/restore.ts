// Bringing a backup into this device's files. First everything is worked out (planRestore: no writes), so
// the screen can say what would change; then it's saved in one go (applyRestore), or not at all.
import { isHacerPath, isHistoryPath, isJournalPath, isLazyStub, isTaxonomyPath, merge3, mergeJournals, mergeLogs, mergeTaxonomy, readBackup, contentRev, type BackupInput, type BackupItem } from '../core';
import type { FileStore, LocalFile } from './repo';

export type RestoreMode = 'merge' | 'replace';

export interface RestoreStats {
  added: number;
  updated: number;
  merged: number;
  unchanged: number;
  removed: number;
  /** What's here is newer than the backup's copy, so it stays as it is. */
  kept: number;
}

/** Both copies may have changes the other doesn't, and nothing says which came first. Yours stays. */
export interface RestoreConflict {
  path: string;
  theirs: string;
}

export interface RestorePlan {
  mode: RestoreMode;
  stats: RestoreStats;
  put: LocalFile[];
  forget: string[];
  /** Files here that would go: they aren't in the backup. */
  removes: string[];
  /** Files here that the backup's copy would overwrite. */
  overwrites: string[];
  conflicts: RestoreConflict[];
  /** Attachments the backup only mentions: it was made before they were downloaded. */
  missingAttachments: string[];
  /** What the plan would overwrite or remove, as it was when it was worked out. */
  fingerprint: string;
}

/** Your files changed between the preview and the tap, in a way that matters. */
export class RestoreChangedError extends Error {
  constructor() {
    super('Something changed on this device while you were deciding. Check what would happen and try again.');
  }
}
export class RestoreNotConfirmedError extends Error {
  constructor() {
    super('This would delete or overwrite files here, so it needs your go-ahead first.');
  }
}

/** Zip times are to two seconds. */
const TICK = 2_000;
/** Clocks on two devices can disagree by this much. */
const SKEW = 2 * 60_000;

/**
 * The version both copies were edited from, so a three-way merge can tell "changed there" from "older there".
 * 'ours' = the backup's copy came before ours and adds nothing. 'unknown' = can't tell.
 */
export function ancestorOf(cur: LocalFile, inc: BackupItem): { base: string } | 'ours' | 'unknown' {
  if (cur.base !== undefined && inc.content === cur.base) return 'ours';
  // The version the backup's device last synced. Unchanged since: the copy itself.
  const theirBase = inc.syncedAt === undefined ? inc.base : (inc.base ?? inc.content);
  if (cur.rev) {
    if (inc.rev === cur.rev && cur.base !== undefined) return { base: cur.base };
    if (inc.syncedAt !== undefined && cur.syncedAt !== undefined) {
      // Synced versions follow each other, so the older of the two is behind both copies.
      if (inc.syncedAt < cur.syncedAt - SKEW) return theirBase === inc.content ? 'ours' : { base: theirBase! };
      if (inc.syncedAt > cur.syncedAt + SKEW && cur.base !== undefined) return { base: cur.base };
    }
    if (theirBase !== undefined && theirBase === cur.base) return { base: theirBase };
  } else {
    // Never in the cloud from here: the version in common is the one that last came across in a backup.
    if (cur.base !== undefined && inc.mtime + TICK >= (cur.syncedAt ?? cur.mtime)) return { base: cur.base };
    if (cur.base === undefined && theirBase !== undefined) return theirBase === inc.content ? 'ours' : { base: theirBase };
  }
  // Nothing changed here since the last sync, and that was after the backup's copy.
  if (!cur.dirty && inc.mtime + TICK < cur.mtime) return 'ours';
  return 'unknown';
}

export function planRestore(items: BackupItem[], local: LocalFile[], mode: RestoreMode, now = Date.now()): RestorePlan {
  const byLower = new Map<string, LocalFile>();
  const twins: LocalFile[] = [];
  const gone = new Map<string, LocalFile>();
  for (const f of local) {
    const key = f.path.toLowerCase();
    const twin = byLower.get(key);
    if (f.deleted) gone.set(key, f);
    else if (!twin) byLower.set(key, f);
    else if (f.rev && !twin.rev) {
      byLower.set(key, f); // the one the cloud knows
      twins.push(twin);
    } else twins.push(f);
  }
  const plan: RestorePlan = { mode, stats: { added: 0, updated: 0, merged: 0, unchanged: 0, removed: 0, kept: 0 }, put: [], forget: [], removes: [], overwrites: [], conflicts: [], missingAttachments: [], fingerprint: '' };
  const { stats } = plan;
  const seen = new Set<string>();
  const touched: LocalFile[] = [];
  const save = (cur: LocalFile, content: string, more: Partial<LocalFile> = {}) => plan.put.push({ ...cur, content, dirty: true, deleted: false, mtime: now, ...more });

  for (const inc of items) {
    const key = inc.path.toLowerCase();
    seen.add(key);
    const cur = byLower.get(key);
    if (isLazyStub(inc.content)) {
      // A placeholder never takes the place of the real thing, and can't bring it back either.
      if (!cur || isLazyStub(cur.content)) plan.missingAttachments.push(cur?.path ?? inc.path);
      if (cur) stats.unchanged++;
      continue;
    }
    if (!cur) {
      // Deleted here but not sent yet: carry on from the version the cloud still has.
      const was = gone.get(key);
      plan.put.push({ path: was?.path ?? inc.path, content: inc.content, rev: was?.rev ?? null, dirty: true, deleted: false, mtime: inc.mtime || now, base: was?.rev ? was.base : inc.content, syncedAt: was?.rev ? was.syncedAt : now });
      stats.added++;
      continue;
    }
    if (cur.content === inc.content) {
      stats.unchanged++;
      continue;
    }
    // From here on the file keeps the name it has: names that differ only in capitals are one file.
    if (mode === 'replace') {
      save(cur, inc.content);
      plan.overwrites.push(cur.path);
      touched.push(cur);
      stats.updated++;
      continue;
    }
    if (isLazyStub(cur.content)) {
      stats.kept++; // the cloud has it
      continue;
    }
    const union = isJournalPath(inc.path) ? mergeJournals(cur.content, inc.content) : isHistoryPath(inc.path) ? mergeLogs(cur.content, inc.content) : isTaxonomyPath(inc.path) ? mergeTaxonomy(cur.content, inc.content) : null;
    if (union !== null) {
      if (union === cur.content) stats.unchanged++;
      else {
        save(cur, union);
        stats.merged++;
      }
      continue;
    }
    if (key.endsWith('.md')) {
      const from = ancestorOf(cur, inc);
      if (from === 'ours') stats.kept++;
      else if (from === 'unknown') {
        stats.kept++;
        plan.conflicts.push({ path: cur.path, theirs: inc.content });
      } else {
        const merged = merge3(from.base, cur.content, inc.content);
        // Never synced: what just came across is what the two devices now have in common.
        const common = cur.rev ? {} : { base: inc.content, syncedAt: now };
        if (merged === cur.content) stats.kept++;
        else {
          save(cur, merged, common);
          stats.merged++;
        }
      }
      continue;
    }
    // Another vault key would lock you out of the private notes that are here.
    if (/\/_vault\.json$/i.test(cur.path)) {
      stats.kept++;
      plan.conflicts.push({ path: cur.path, theirs: inc.content });
    } else if (inc.mtime >= cur.mtime) {
      save(cur, inc.content, { mtime: inc.mtime });
      plan.overwrites.push(cur.path);
      stats.updated++;
    } else stats.kept++;
  }

  if (mode === 'replace') {
    // A second spelling of a file that's staying: only this device's record of it goes.
    for (const t of twins) {
      const key = t.path.toLowerCase();
      if (!seen.has(key)) continue;
      plan.forget.push(t.path);
      // A second spelling can contain unsent edits. Show the loss and recheck
      // its contents at confirmation, without issuing a cloud delete.
      if (t.content !== byLower.get(key)?.content) {
        plan.removes.push(t.path);
        touched.push(t);
        stats.removed++;
      }
    }
    for (const cur of [...byLower.values(), ...twins]) {
      if (seen.has(cur.path.toLowerCase()) || !isHacerPath(cur.path)) continue;
      if (cur.rev) plan.put.push({ ...cur, deleted: true, dirty: false, mtime: now });
      else plan.forget.push(cur.path);
      plan.removes.push(cur.path);
      touched.push(cur);
      stats.removed++;
    }
  }
  plan.fingerprint = contentRev(touched.map((f) => `${f.path}\n${contentRev(f.content)}`).sort().join('\n'));
  return plan;
}

/** Would lose something that's only here. */
export const isDestructive = (p: RestorePlan): boolean => p.mode === 'replace' && (p.removes.length > 0 || p.overwrites.length > 0);

/** Check the chosen file and work out what it would do. Writes nothing; throws BackupError if it can't be used. */
export async function previewRestore(input: BackupInput, files: FileStore, mode: RestoreMode): Promise<{ items: BackupItem[]; plan: RestorePlan }> {
  const { items } = await readBackup(input);
  return { items, plan: planRestore(items, await files.all(), mode) };
}

/**
 * Save it, all in one transaction. The plan is worked out again on the files as they are at that moment;
 * for a destructive one, `confirmed` is the plan the user said yes to, and it has to still be true.
 */
export async function applyRestore(items: BackupItem[], files: FileStore, mode: RestoreMode, confirmed?: RestorePlan): Promise<RestorePlan> {
  let done: RestorePlan | null = null;
  await files.modifyAll((now) => {
    const plan = planRestore(items, now, mode);
    if (isDestructive(plan)) {
      if (!confirmed) throw new RestoreNotConfirmedError();
      if (confirmed.fingerprint !== plan.fingerprint) throw new RestoreChangedError();
    }
    done = plan;
    return { put: plan.put, forget: plan.forget };
  });
  return done!;
}

/** Take the backup's version of a file the merge left alone. Returns what was there, for Undo. */
export async function takeBackupVersion(c: RestoreConflict, files: FileStore): Promise<string | null> {
  let was: string | null = null;
  await files.modify(c.path, (now) => {
    was = now && !now.deleted ? now.content : null;
    return { ...(now ?? { path: c.path, rev: null }), content: c.theirs, dirty: true, deleted: false, mtime: Date.now() };
  });
  return was;
}
