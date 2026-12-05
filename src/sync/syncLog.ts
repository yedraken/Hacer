// Persistent, token-safe sync logger for diagnosing Dropbox, Google Drive, GitHub and File sync.
import { StorageAuthError, StorageOfflineError } from '../storage/storageAdapter';

export type SyncLogLevel = 'info' | 'warn' | 'error';

export interface SyncLogEntry {
  id: number;
  at: number;
  level: SyncLogLevel;
  provider: string;
  op: string;
  message: string;
  detail?: string;
}

export interface SyncLastError {
  at: number;
  provider: string;
  op: string;
  message: string;
  detail?: string;
  hint?: string;
  auth: boolean;
}

const STORAGE_KEY = 'hacer.syncLog.v1';
const MAX_ENTRIES = 250;

/** Scrub tokens/secrets so logs are always safe to copy and share. */
export function sanitizeLogText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+/g, '[github-token]')
    .replace(/\bsl\.[A-Za-z0-9._-]+/g, '[dropbox-token]')
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, '[google-token]')
    .replace(/((?:access_token|refresh_token|client_secret|code_verifier|code)=)[^&\s"']+/gi, '$1[redacted]');
}

export function extractErrorInfo(e: unknown): { message: string; detail?: string; hint?: string; auth: boolean } {
  if (e instanceof StorageAuthError) {
    return { message: e.message || 'Authentication or permission error', detail: e.detail, hint: e.hint, auth: true };
  }
  if (e instanceof StorageOfflineError) {
    return { message: e.message || 'Sync service unreachable', detail: e.detail, hint: e.hint, auth: false };
  }
  if (e instanceof Error) {
    return { message: e.message || e.name, detail: e.name !== 'Error' ? e.name : undefined, auth: false };
  }
  return { message: String(e || 'Unknown error'), auth: false };
}

type Listener = () => void;

let entries: SyncLogEntry[] = [];
let lastErr: SyncLastError | null = null;
let nextId = 1;
const listeners = new Set<Listener>();

function loadPersisted(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { entries?: SyncLogEntry[]; lastError?: SyncLastError | null };
    if (Array.isArray(parsed.entries)) {
      entries = parsed.entries.slice(-MAX_ENTRIES);
      nextId = entries.reduce((m, e) => Math.max(m, e.id), 0) + 1;
    }
    if (parsed.lastError) lastErr = parsed.lastError;
  } catch {
    /* ignore corrupt or unavailable storage */
  }
}

function persist(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ entries: entries.slice(-MAX_ENTRIES), lastError: lastErr }));
  } catch {
    /* private mode or quota */
  }
}

function notify(): void {
  listeners.forEach((l) => l());
}

loadPersisted();

function push(level: SyncLogLevel, provider: string, op: string, message: string, detail?: string): SyncLogEntry {
  const entry: SyncLogEntry = {
    id: nextId++,
    at: Date.now(),
    level,
    provider,
    op,
    message: sanitizeLogText(message),
    ...(detail ? { detail: sanitizeLogText(detail) } : {}),
  };
  entries = [...entries.slice(-(MAX_ENTRIES - 1)), entry];
  persist();
  notify();
  return entry;
}

export const syncLog = {
  info(provider: string, op: string, message: string, detail?: string): SyncLogEntry {
    return push('info', provider, op, message, detail);
  },
  warn(provider: string, op: string, message: string, detail?: string): SyncLogEntry {
    return push('warn', provider, op, message, detail);
  },
  error(provider: string, op: string, message: string, detail?: string): SyncLogEntry {
    return push('error', provider, op, message, detail);
  },
  recordError(provider: string, op: string, e: unknown): SyncLastError {
    const info = extractErrorInfo(e);
    const err: SyncLastError = {
      at: Date.now(),
      provider,
      op,
      message: sanitizeLogText(info.message),
      detail: info.detail ? sanitizeLogText(info.detail) : undefined,
      hint: info.hint ? sanitizeLogText(info.hint) : undefined,
      auth: info.auth,
    };
    lastErr = err;
    push('error', provider, op, err.message, [err.detail, err.hint].filter(Boolean).join(' — ') || undefined);
    return err;
  },
  clearError(): void {
    if (!lastErr) return;
    lastErr = null;
    persist();
    notify();
  },
  entries(): SyncLogEntry[] {
    return entries;
  },
  lastError(): SyncLastError | null {
    return lastErr;
  },
  clear(): void {
    entries = [];
    lastErr = null;
    persist();
    notify();
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  formatText(header?: Record<string, string | number | boolean | null | undefined>): string {
    const lines: string[] = [];
    lines.push(`Hacer Sync Log (${new Date().toISOString()})`);
    if (header) {
      for (const [k, v] of Object.entries(header)) {
        if (v !== undefined && v !== null) lines.push(`${k}: ${v}`);
      }
    }
    if (lastErr) {
      lines.push(`Last error [${lastErr.provider}/${lastErr.op}]: ${lastErr.message}`);
      if (lastErr.detail) lines.push(`  Detail: ${lastErr.detail}`);
      if (lastErr.hint) lines.push(`  Hint: ${lastErr.hint}`);
    }
    lines.push('---');
    for (const e of entries) {
      const ts = new Date(e.at).toISOString();
      lines.push(`${ts} [${e.level.toUpperCase()}] [${e.provider}/${e.op}] ${e.message}${e.detail ? ` | ${e.detail}` : ''}`);
    }
    return lines.join('\n');
  },
};
