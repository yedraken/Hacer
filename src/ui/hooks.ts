import { useEffect, useMemo, useState } from 'react';
import { keyVault } from '../ai/keyVault';
import { getRuntime, remoteFolders, syncStatus, type Runtime } from '../app/runtime';
import { settings, type AppSettings } from '../app/settings';
import { metasFromFiles, tasksFromFiles } from '../app/taskService';
import type { ProjectMeta, Task } from '../core';
import { encryption, type EncryptionState } from '../sync/encryption';
import { localDb } from '../storage/db';
import type { Capture, LocalFile } from '../storage/repo';
import type { SyncStatus } from '../sync/mirror';
import { syncLog, type SyncLastError, type SyncLogEntry } from '../sync/syncLog';

export function useRuntime(secondary = false): Runtime | null {
  const [rt, setRt] = useState<Runtime | null>(null);
  useEffect(() => {
    let live = true;
    getRuntime({ secondary }).then((r) => live && setRt(r));
    return () => {
      live = false;
    };
  }, [secondary]);
  return rt;
}

function useFiles(): LocalFile[] | null {
  const [files, setFiles] = useState<LocalFile[] | null>(null);
  useEffect(() => localDb.files.subscribe(setFiles), []);
  return files;
}

/** Tasks and project settings, both derived from the files. */
export function useWorkspace(): { tasks: Task[] | null; metas: Record<string, ProjectMeta> } {
  const files = useFiles();
  const tasks = useMemo(() => (files ? tasksFromFiles(files) : null), [files]);
  const metas = useMemo(() => (files ? metasFromFiles(files) : {}), [files]);
  return { tasks, metas };
}

export function useEncryption(): EncryptionState {
  const [s, setS] = useState<EncryptionState>(encryption.state);
  useEffect(() => encryption.subscribe(setS), []);
  return s;
}

/** Re-render every minute (relative times like "5 min ago"). */
export function useMinuteTick(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  return n;
}

export function useCaptures(): Capture[] {
  const [c, setC] = useState<Capture[]>([]);
  useEffect(() => localDb.captures.subscribe(setC), []);
  return c;
}

export function useSettings(): AppSettings {
  const [s, setS] = useState(settings.get());
  useEffect(() => settings.subscribe(setS), []);
  return s;
}

export function useSyncStatus(): SyncStatus {
  const [s, setS] = useState<SyncStatus>('off');
  useEffect(() => syncStatus.subscribe(setS), []);
  return s;
}

export function useSyncLog(): { entries: SyncLogEntry[]; lastError: SyncLastError | null } {
  const [snap, setSnap] = useState<{ entries: SyncLogEntry[]; lastError: SyncLastError | null }>(() => ({
    entries: syncLog.entries(),
    lastError: syncLog.lastError(),
  }));
  useEffect(() => syncLog.subscribe(() => setSnap({ entries: syncLog.entries(), lastError: syncLog.lastError() })), []);
  return snap;
}

export function useRemoteFolders(): string[] {
  const [f, setF] = useState<string[]>([]);
  useEffect(() => remoteFolders.subscribe(setF), []);
  return f;
}

/** Which providers have a key (never the keys themselves). */
export function useConfiguredProviders() {
  const [c, setC] = useState(keyVault.configured());
  useEffect(() => keyVault.subscribe(() => setC(keyVault.configured())), []);
  return c;
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

/** Applies Auto / Light / Night to <html>. */
export function useTheme(theme: AppSettings['theme']) {
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  useEffect(() => {
    const dark = theme === 'night' || (theme === 'auto' && systemDark);
    document.documentElement.classList.toggle('dark', dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111923' : '#fbfaf6');
  }, [theme, systemDark]);
}
