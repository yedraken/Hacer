// S32 private scratchpad store. Kept apart from tasks on purpose ("useNotesStore"): decrypted
// notes live only in this module's memory while unlocked, never in the task list, search,
// widgets, digests or anything sent to an AI.
import { platform } from '../adapters/platform';
import { SECRET_NOTES, secrets } from '../adapters/secrets';
import { localDb } from '../storage/db';
import {
  VAULT_PATH,
  WrongPasswordError,
  createVault,
  exportPrivate,
  importPrivate,
  isPrivateNotePath,
  newId,
  newNotePath,
  openNote,
  parseVault,
  rewrapVault,
  sealNote,
  unlockVault,
  type NotesVault,
  type PrivateNote,
} from '../core';
import type { LocalFile } from '../storage/repo';
import type { TaskService } from './taskService';

const AUTO_LOCK_MS = 5 * 60_000;
const HIDDEN_LOCK_MS = 60_000;

export type NotesState = { status: 'none' } | { status: 'locked'; biometric: boolean } | { status: 'unlocked'; notes: PrivateNote[]; biometric: boolean; unreadable: number };

let svc: TaskService | null = null;
let key: CryptoKey | null = null;
let vault: NotesVault | null = null;
let notes: PrivateNote[] = [];
let unreadable = 0;
let biometric = false;
let ready: Promise<void> | null = null;
let lockTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(s: NotesState) => void>();
let lastFiles: LocalFile[] = [];

const compute = (): NotesState => (!vault ? { status: 'none' } : key ? { status: 'unlocked', notes, biometric, unreadable } : { status: 'locked', biometric });
let snap: NotesState = compute();
/** Stable snapshot (useSyncExternalStore needs the same object until something changes). */
const state = (): NotesState => snap;
const emit = () => {
  snap = compute();
  listeners.forEach((l) => l(snap));
};

function touch() {
  if (lockTimer) clearTimeout(lockTimer);
  if (key) lockTimer = setTimeout(() => privateNotes.lock(), AUTO_LOCK_MS);
}

// Decrypted notes by path + ciphertext, so a sync of an unrelated file doesn't re-open every note.
let cache = new Map<string, PrivateNote>();

async function decryptAll(files: LocalFile[]) {
  if (!key) return;
  const k = key;
  const out: PrivateNote[] = [];
  const next = new Map<string, PrivateNote>();
  let bad = 0;
  for (const f of files) {
    if (f.deleted || !isPrivateNotePath(f.path)) continue;
    const id = f.path + '\u0000' + f.content;
    try {
      const n = cache.get(id) ?? (await openNote(k, f.path, f.content));
      next.set(id, n);
      out.push(n);
    } catch {
      bad++;
    }
  }
  if (key !== k) return; // locked meanwhile: keep nothing
  cache = next;
  notes = out.sort((a, b) => b.updated - a.updated);
  unreadable = bad;
  emit();
}

function start() {
  if (ready) return ready;
  ready = (async () => {
    biometric = platform !== 'web' && !!(await secrets.get(SECRET_NOTES).catch(() => null));
    localDb.files.subscribe((files) => {
      lastFiles = files;
      const v = files.find((f) => f.path.toLowerCase() === VAULT_PATH.toLowerCase() && !f.deleted);
      const parsed = parseVault(v?.content);
      if (JSON.stringify(parsed) !== JSON.stringify(vault)) {
        // A new password set on another device: the key we hold still opens the notes (same keypair).
        if (vault && parsed && parsed.pub !== vault.pub) key = null;
        vault = parsed;
      }
      if (key) void decryptAll(files);
      else emit();
    });
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', () => {
        if (hiddenTimer) clearTimeout(hiddenTimer);
        if (document.visibilityState === 'hidden' && key) hiddenTimer = setTimeout(() => privateNotes.lock(), HIDDEN_LOCK_MS);
      });
  })();
  return ready;
}

/** Fingerprint / face (Android) or Windows Hello. Resolves false if cancelled or unavailable. */
async function verifyUser(reason: string): Promise<boolean> {
  try {
    if (platform === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<boolean>('hello_verify', { reason });
    }
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      return (await TriageNative.biometricVerify({ reason })).ok;
    }
  } catch {
    /* fall through */
  }
  return false;
}

export async function biometricAvailable(): Promise<boolean> {
  try {
    if (platform === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<boolean>('hello_available');
    }
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      return (await TriageNative.biometricStatus()).available;
    }
  } catch {
    /* none */
  }
  return false;
}

export const privateNotes = {
  attach(service: TaskService) {
    svc = service;
    void start();
  },
  state,
  subscribe(l: (s: NotesState) => void): () => void {
    void start();
    listeners.add(l);
    l(state());
    return () => void listeners.delete(l);
  },

  async setup(password: string, useBiometric: boolean): Promise<void> {
    if (!svc) throw new Error('not ready');
    const made = await createVault(password);
    await svc.writeRaw(VAULT_PATH, JSON.stringify(made.vault, null, 2) + '\n');
    vault = made.vault;
    key = made.key;
    if (useBiometric) await this.setBiometric(true);
    touch();
    await decryptAll(lastFiles);
    emit();
  },

  async unlock(password: string): Promise<boolean> {
    if (!vault) return false;
    try {
      key = await unlockVault(vault, password);
    } catch (e) {
      if (e instanceof WrongPasswordError) return false;
      throw e;
    }
    touch();
    await decryptAll(lastFiles);
    emit();
    return true;
  },

  async unlockBiometric(): Promise<boolean> {
    if (!vault || !biometric) return false;
    if (!(await verifyUser('Unlock private notes'))) return false;
    const stored = await secrets.get(SECRET_NOTES).catch(() => null);
    if (!stored) return false;
    try {
      key = await importPrivate(stored);
    } catch {
      return false;
    }
    touch();
    await decryptAll(lastFiles);
    emit();
    return true;
  },

  async setBiometric(on: boolean): Promise<boolean> {
    if (!on) {
      await secrets.remove(SECRET_NOTES).catch(() => {});
      biometric = false;
      emit();
      return true;
    }
    if (!key || platform === 'web' || !(await verifyUser('Turn on unlock with fingerprint or Windows Hello'))) return false;
    await secrets.set(SECRET_NOTES, await exportPrivate(key));
    biometric = true;
    emit();
    return true;
  },

  async changePassword(password: string): Promise<void> {
    if (!svc || !vault || !key) throw new Error('locked');
    vault = await rewrapVault(vault, key, password);
    await svc.writeRaw(VAULT_PATH, JSON.stringify(vault, null, 2) + '\n');
    emit();
  },

  lock() {
    key = null;
    notes = [];
    cache = new Map();
    if (lockTimer) clearTimeout(lockTimer);
    emit();
  },

  /** Saves while locked too: sealing needs only the public key. Returns the note's path. */
  async save(path: string | null, body: string, created?: number): Promise<string | null> {
    if (!svc || !vault) return null;
    const now = Date.now();
    const p = path ?? newNotePath(newId());
    const prev = path ? notes.find((n) => n.path === path) : undefined;
    if (!body.trim()) {
      if (path) await svc.writeRaw(path, null);
      return null;
    }
    await svc.writeRaw(p, await sealNote(vault, { body, created: created ?? prev?.created ?? now, updated: now }));
    touch();
    return p;
  },

  async remove(path: string): Promise<void> {
    await svc?.writeRaw(path, null);
    touch();
  },

  touch,

  /** Reset: forget the fingerprint key on this device. */
  async forgetDevice(): Promise<void> {
    await secrets.remove(SECRET_NOTES).catch(() => {});
    biometric = false;
    this.lock();
  },
};
