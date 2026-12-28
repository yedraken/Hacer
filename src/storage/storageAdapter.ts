// Remote file storage contract. Dropbox today; Google Drive could implement it later.
export interface RemoteEntry {
  path: string; // display-cased path relative to the app root, e.g. "/Inbox/Call Dave.md"
  rev: string;
  serverModified: number; // epoch ms
  /**
   * For a drive that can be put back to an older copy behind our back (one shared file): goes up with every
   * save of this path, so an old version is recognised. Absent = can't tell.
   */
  version?: number;
}

export interface ListResult {
  files: RemoteEntry[];
  deleted: string[]; // lower-cased paths removed since the cursor
  folders: string[];
  cursor: string;
  reset: boolean; // true when this is a full listing (no cursor, or cursor expired)
  /** Full listings of a drive that records deletions: every lower-cased path deleted on purpose, and its version. */
  deletions?: Map<string, number>;
  /** Which file or drive the versions belong to; they mean nothing in another one. */
  store?: string;
}

export interface StorageAdapter {
  readonly name: string;
  isConnected(): Promise<boolean>;
  /** Full listing when cursor is null, otherwise changes since the cursor. Recursive. */
  list(cursor: string | null): Promise<ListResult>;
  download(path: string): Promise<{ content: string; rev: string }>;
  /** rev = expected current remote rev (null = must not exist). Throws ConflictError on mismatch. */
  upload(path: string, content: string, rev: string | null): Promise<{ rev: string; version?: number }>;
  /** Throws NotFoundError if already gone. */
  remove(path: string, rev?: string | null): Promise<{ version: number } | void>;
  createFolder(path: string): Promise<void>;
  waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean; backoffS?: number }>;
  disconnect(): Promise<void>;
  /** A public, read-only https link to a file (used for the calendar feed). */
  publicLink?(path: string): Promise<string>;
  /** Actively verifies read + write permissions and returns a human-readable diagnostic. */
  testConnection?(): Promise<{ ok: boolean; message: string; detail?: string }>;
  /** For drives whose cursor shows only net changes: where we are after our own pushes, or null to list everything next time. */
  currentCursor?(): string | null;
}

export interface StorageErrorOptions {
  detail?: string;
  hint?: string;
}

export class StorageAuthError extends Error {
  detail?: string;
  hint?: string;
  constructor(message: string, opts?: StorageErrorOptions) {
    super(message);
    this.name = 'StorageAuthError';
    this.detail = opts?.detail;
    this.hint = opts?.hint;
  }
}

export class StorageOfflineError extends Error {
  detail?: string;
  hint?: string;
  constructor(message: string, opts?: StorageErrorOptions) {
    super(message);
    this.name = 'StorageOfflineError';
    this.detail = opts?.detail;
    this.hint = opts?.hint;
  }
}

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
