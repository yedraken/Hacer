// Local mirror of the cloud folder (spec §1): every task is a file; IndexedDB just holds the files.
import type { Source } from '../core';

export interface LocalFile {
  path: string; // "/Inbox/Call Dave.md"
  content: string;
  /** Dropbox rev of the version we last saw remotely; null = never uploaded. */
  rev: string | null;
  dirty: boolean; // changed locally, not yet uploaded
  deleted: boolean; // deleted locally, delete not yet sent
  mtime: number; // last local change, epoch ms
  /** The content as last synced (both sides agreed), for field-by-field merges. */
  base?: string;
  /** When this device and the cloud last had the same version (`base`), epoch ms. Orders versions between devices. */
  syncedAt?: number;
}

/** Text captured before triage. Spec §3: no file exists until triage finishes. */
export interface Capture {
  id: string;
  raw: string;
  source: Source;
  project: string;
  createdAt: number;
  /** The day you picked in the "when?" chips; overrides the parsed date. */
  due?: string | null;
  /** A slot picked in the calendar. A day or time in the words wins. */
  slot?: Slot;
}

export interface Slot {
  date: string;
  time: string;
  minutes: number;
  timer: boolean;
}

export interface FileStore {
  all(): Promise<LocalFile[]>;
  get(path: string): Promise<LocalFile | undefined>;
  put(f: LocalFile): Promise<void>;
  bulkPut(fs: LocalFile[]): Promise<void>;
  remove(path: string): Promise<void>; // forget entirely (after remote delete confirmed)
  /**
   * Look at the file as it is now and change it, with nothing able to write in between. Return the new
   * file, null to forget it, or undefined to leave it alone. Sync uses this after every network call, so
   * an edit made meanwhile is never overwritten.
   */
  modify(path: string, change: (now: LocalFile | undefined) => LocalFile | null | undefined): Promise<void>;
  /**
   * Look at every file and save changes to any number of them in one transaction: all of them happen or
   * none do, with nothing able to write in between.
   */
  modifyAll(change: (now: LocalFile[]) => { put: LocalFile[]; forget?: string[] }): Promise<void>;
  subscribe(cb: (files: LocalFile[]) => void): () => void;
}

export interface CaptureStore {
  all(): Promise<Capture[]>;
  /** The Android queue delivers one item at a time until its save is acknowledged. */
  put(c: Capture, nativeId?: string): Promise<void>;
  remove(id: string): Promise<void>;
  subscribe(cb: (c: Capture[]) => void): () => void;
}

export interface KeyValue {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  del(key: string): Promise<void>;
}

export interface LocalDb {
  files: FileStore;
  captures: CaptureStore;
  kv: KeyValue;
  /** Delete the whole local database (reset). */
  destroy(): Promise<void>;
}
