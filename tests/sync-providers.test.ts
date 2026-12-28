// Tests for Sync Logger, Dropbox read+write scopes, Google Drive restart hydration,
// GitHub empty-repo bootstrap & error handling, and Backup / Active File Sync.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBackup, parseBackup, parseTaskFile, serializeBackup, serializeTask, unzip, zip } from '../src/core';
import { DropboxAdapter, DROPBOX_REQUIRED_SCOPES, authorizeUrl, exchangeCode, missingDropboxScopes } from '../src/storage/dropbox';
import { SingleFileSyncAdapter, type SingleFileTransport } from '../src/storage/fileSync';
import { applyRestore, previewRestore } from '../src/storage/restore';
import { GitHubAdapter, checkGithub, parseRepoName, setGithubRepo, setGithubToken } from '../src/storage/github';
import { GoogleDriveAdapter } from '../src/storage/googleDrive';
import type { FileStore, KeyValue, LocalFile } from '../src/storage/repo';
import { ConflictError, StorageAuthError, StorageOfflineError } from '../src/storage/storageAdapter';
import { googleAuth, scopes as googleScopes } from '../src/sync/googleAuth';
import { Mirror } from '../src/sync/mirror';
import { sanitizeLogText, syncLog } from '../src/sync/syncLog';
import { setCloudApps } from '../src/config';

// Simple in-memory localStorage polyfill for Node test environment.
function installStorage() {
  const store = new Map<string, string>();
  const ls = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  return store;
}

function makeDevice() {
  const files = new Map<string, LocalFile>();
  const kv = new Map<string, unknown>();
  const store: FileStore = {
    all: async () => [...files.values()],
    get: async (p) => files.get(p),
    put: async (f) => void files.set(f.path, f),
    bulkPut: async (fs) => fs.forEach((f) => files.set(f.path, f)),
    remove: async (p) => void files.delete(p),
    modifyAll: async (change) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
    modify: async (p, change) => { const r = change(files.get(p)); if (r === null) files.delete(p); else if (r) files.set(p, r); },
    subscribe: () => () => {},
  };
  const kvs: KeyValue = {
    get: async <T,>(k: string) => kv.get(k) as T,
    set: async (k, v) => void kv.set(k, v),
    del: async (k) => void kv.delete(k),
  };
  return { files, store, kvs };
}

const mkTask = (title: string, id = title) => serializeTask({ ...parseTaskFile(`/Inbox/${title}.md`, '', () => id), title, notes: '', subtasks: [] });
const mkLocal = (path: string, content: string): LocalFile => ({ path, content, rev: null, dirty: true, deleted: false, mtime: Date.now() });

const jsonRes = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('syncLog', () => {
  beforeEach(() => {
    installStorage();
    syncLog.clear();
  });

  it('redacts tokens and secrets from logged messages', () => {
    const cleaned = sanitizeLogText('Authorization: Bearer secret123 github_pat_abc123_XYZ ghp_999 sl.B_tok ya29.google client_secret=supersecret');
    expect(cleaned).not.toContain('secret123');
    expect(cleaned).not.toContain('github_pat_abc123_XYZ');
    expect(cleaned).not.toContain('ghp_999');
    expect(cleaned).not.toContain('sl.B_tok');
    expect(cleaned).not.toContain('ya29.google');
    expect(cleaned).not.toContain('supersecret');
    expect(cleaned).toContain('[redacted]');
  });

  it('records auth error hints and formats diagnostic text', () => {
    const err = new StorageAuthError('Missing write scope', { detail: 'required_scope: files.content.write', hint: 'Click Submit on Permissions tab' });
    syncLog.recordError('Dropbox', 'upload', err);
    expect(syncLog.lastError()?.hint).toBe('Click Submit on Permissions tab');
    const txt = syncLog.formatText({ provider: 'Dropbox' });
    expect(txt).toContain('Missing write scope');
    expect(txt).toContain('Click Submit on Permissions tab');
    syncLog.clearError();
    expect(syncLog.lastError()).toBeNull();
  });
});

describe('Dropbox read+write scopes and error handling', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    installStorage();
    syncLog.clear();
    setCloudApps({ dropbox: 'test-dbx-key' });
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('asks for the app\'s own permissions (no scope list) and force_reapprove in authorizeUrl', () => {
    const url = new URL(authorizeUrl('chal123', null, ''));
    // A scope list the app hasn't ticked makes Dropbox refuse ("No scope requested can be granted").
    expect(url.searchParams.get('scope')).toBe(null);
    expect(url.searchParams.get('force_reapprove')).toBe('true');
    expect(url.searchParams.get('token_access_type')).toBe('offline');
  });

  it('detects missing write scopes when token is read-only', () => {
    expect(missingDropboxScopes('files.metadata.read files.content.read')).toEqual(['files.metadata.write', 'files.content.write']);
    expect(missingDropboxScopes(DROPBOX_REQUIRED_SCOPES.join(' '))).toEqual([]);
  });

  it('rejects a read-only Dropbox token during exchangeCode with a clear hint', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonRes(200, {
        access_token: 'sl.readonly',
        refresh_token: 'ref1',
        expires_in: 14400,
        scope: 'files.metadata.read files.content.read',
      }),
    ) as typeof fetch;

    await expect(exchangeCode('code123', 'ver123', null)).rejects.toSatisfy((e: unknown) => {
      return e instanceof StorageAuthError && e.message.includes('files.content.write') && !!e.hint?.includes('Submit');
    });
  });

  it('classifies Dropbox 400 missing_scope as StorageAuthError instead of offline', async () => {
    // First store valid tokens
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return jsonRes(200, {
          access_token: 'sl.ok',
          refresh_token: 'ref1',
          expires_in: 14400,
          scope: DROPBOX_REQUIRED_SCOPES.join(' '),
        });
      }
      return jsonRes(400, {
        error_summary: 'missing_scope/...',
        error: { '.tag': 'missing_scope', required_scope: 'files.content.write' },
      });
    }) as typeof fetch;

    await exchangeCode('code-ok', 'ver-ok', null);
    const adapter = new DropboxAdapter();
    await expect(adapter.upload('/Inbox/a.md', 'hi', null)).rejects.toBeInstanceOf(StorageAuthError);
  });
});

describe('Google Drive fixes', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    installStorage();
    syncLog.clear();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('only requests Drive scope for Drive sync (not Calendar scopes)', () => {
    expect(googleScopes('drive')).not.toContain('calendar');
    expect(googleScopes('calendar')).toContain('calendar.events');
  });

  it('hydrates path index after restart even when a saved cursor is passed', async () => {
    vi.spyOn(googleAuth, 'accessToken').mockResolvedValue('ya29.fake');
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = decodeURIComponent(String(input).replace(/\+/g, ' '));
      calls.push(url);
      if (url.includes('triageRoot')) return jsonRes(200, { files: [{ id: 'root-1', name: 'Hacer' }] });
      if (url.includes('/changes/startPageToken')) return jsonRes(200, { startPageToken: 'tok-99' });
      if (url.includes("'root-1' in parents")) {
        return jsonRes(200, { files: [{ id: 'inbox-1', name: 'Inbox', mimeType: 'application/vnd.google-apps.folder', parents: ['root-1'] }] });
      }
      if (url.includes("'inbox-1' in parents")) {
        return jsonRes(200, {
          files: [{ id: 'file-1', name: 'Call Dave.md', mimeType: 'text/markdown', parents: ['inbox-1'], version: '3', modifiedTime: '2026-12-01T00:00:00Z' }],
        });
      }
      if (url.includes('/files/file-1?alt=media')) return new Response('# Call Dave', { status: 200 });
      if (url.includes('/files/file-1?fields=version')) return jsonRes(200, { id: 'file-1', version: '3' });
      return jsonRes(404, { error: { message: 'unexpected ' + url } });
    }) as typeof fetch;

    // Fresh adapter instance simulating an app restart with a saved cursor from IndexedDB.
    const drive = new GoogleDriveAdapter();
    const res = await drive.list('old-cursor-from-previous-session');
    expect(res.reset).toBe(true);
    expect(res.cursor).toBe('tok-99');
    expect(res.files.map((f) => f.path)).toEqual(['/Inbox/Call Dave.md']);

    // Now download works because the index was hydrated!
    const dl = await drive.download('/Inbox/Call Dave.md');
    expect(dl.content).toBe('# Call Dave');
    expect(dl.rev).toBe('3');
    expect(calls.some((u) => u.includes('/changes/startPageToken'))).toBe(true);
  });

  it('classifies Drive API disabled 403 as StorageAuthError with actionable hint', async () => {
    vi.spyOn(googleAuth, 'accessToken').mockResolvedValue('ya29.fake');
    globalThis.fetch = vi.fn(async () =>
      jsonRes(403, {
        error: {
          message: 'Google Drive API has not been used in project 123 before or it is disabled.',
          errors: [{ reason: 'accessNotConfigured' }],
        },
      }),
    ) as typeof fetch;

    const drive = new GoogleDriveAdapter();
    await expect(drive.list(null)).rejects.toSatisfy((e: unknown) => {
      return e instanceof StorageAuthError && e.message.includes('not enabled') && !!e.hint?.includes('Google Drive API');
    });
  });
});

describe('GitHub sync fixes', () => {
  const origFetch = globalThis.fetch;

  beforeEach(async () => {
    installStorage();
    syncLog.clear();
    await setGithubToken('github_pat_test');
    setGithubRepo({ owner: 'yedraken', name: 'hacersync', branch: 'main' });
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('parseRepoName handles both bare names and owner/name', () => {
    expect(parseRepoName('hacersync')).toBe('hacersync');
    expect(parseRepoName('yedraken/hacersync')).toBe('hacersync');
    expect(parseRepoName('')).toBe('hacer-tasks');
  });

  it('bootstraps an empty GitHub repository by omitting branch on the first PUT and advancing cursor', async () => {
    const putBodies: Record<string, unknown>[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes('/git/ref/heads/')) return jsonRes(409, { message: 'Git Repository is empty.' });
      if (init?.method === 'PUT' && url.includes('/contents/')) {
        putBodies.push(JSON.parse(String(init.body)));
        return jsonRes(201, {
          content: { sha: 'blob-sha-1' },
          commit: { sha: 'commit-sha-1', parents: [] },
        });
      }
      if (url.endsWith('/repos/yedraken/hacersync')) return jsonRes(200, { default_branch: 'main' });
      return jsonRes(404, { message: 'not found' });
    }) as typeof fetch;

    const gh = new GitHubAdapter();
    const list = await gh.list(null);
    expect(list.cursor).toBe('empty');

    const up = await gh.upload('/Inbox/First.md', '# Hello', null);
    expect(up.rev).toBe('blob-sha-1');
    // Crucial: first upload to empty repo did NOT pass `branch: "main"` (which would 404 on GitHub).
    expect(putBodies[0]).not.toHaveProperty('branch');
    expect(gh.currentCursor()).toBe('commit-sha-1');
  });

  it('treats 403 permission error as StorageAuthError and distinguishes conflict 422 from invalid-request 422', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes(403, { message: 'Resource not accessible by personal access token' })) as typeof fetch;
    const gh = new GitHubAdapter();
    await expect(gh.upload('/Inbox/a.md', 'x', null)).rejects.toBeInstanceOf(StorageAuthError);

    globalThis.fetch = vi.fn(async () => jsonRes(422, { message: "Invalid request. 'sha' wasn't supplied." })) as typeof fetch;
    await expect(gh.upload('/Inbox/a.md', 'x', null)).rejects.toBeInstanceOf(ConflictError);

    globalThis.fetch = vi.fn(async () => jsonRes(422, { message: 'Invalid path parameter' })) as typeof fetch;
    await expect(gh.upload('/Inbox/a.md', 'x', null)).rejects.toBeInstanceOf(StorageOfflineError);
  });

  it('rejects a classic GitHub token missing the repo scope on a private repo', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonRes(200, { private: true, default_branch: 'main', permissions: { push: true } }, { 'x-oauth-scopes': 'read:user' }),
    ) as typeof fetch;
    const res = await checkGithub('ghp_test', { owner: 'yedraken', name: 'hacersync' });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('repo');
  });
});

describe('Backup file format, unzip, and active file sync', () => {
  beforeEach(() => {
    installStorage();
    syncLog.clear();
  });

  it('round-trips zip() and unzip() with UTF-8 paths and contents', async () => {
    const archive = zip([
      { name: '/Inbox/Café ☕.md', content: 'Buy beans — mañana' },
      { name: '/Projects/Home/Paint.md', content: 'Two coats' },
    ]);
    const files = await unzip(archive);
    expect(files).toEqual([
      { name: '/Inbox/Café ☕.md', content: 'Buy beans — mañana' },
      { name: '/Projects/Home/Paint.md', content: 'Two coats' },
    ]);
  });

  it('actively syncs two devices through a single .hacer.json file including field-by-field merges', async () => {
    let disk: string | null = null;
    const transport: SingleFileTransport = {
      read: async () => disk,
      write: async (s) => {
        disk = s;
      },
    };
    const A = makeDevice();
    const B = makeDevice();
    const ma = new Mirror({ adapter: new SingleFileSyncAdapter(transport), files: A.store, kv: A.kvs, useLongpoll: false, onDrop: async () => {} });
    const mb = new Mirror({ adapter: new SingleFileSyncAdapter(transport), files: B.store, kv: B.kvs, useLongpoll: false, onDrop: async () => {} });

    await A.store.put(mkLocal('/Inbox/Plan trip.md', mkTask('Plan trip')));
    await ma.start();
    expect(disk).toBeTruthy();
    expect(Object.keys(parseBackup(disk!).files)).toEqual(['/inbox/plan trip.md']);

    await mb.start();
    expect(B.files.get('/Inbox/Plan trip.md')?.content).toContain('Plan trip');

    // Both devices edit different fields offline
    const fa = A.files.get('/Inbox/Plan trip.md')!;
    const fb = B.files.get('/Inbox/Plan trip.md')!;
    await A.store.put({ ...fa, content: fa.content.replace('urgency_score: 1', 'urgency_score: 5'), dirty: true, mtime: Date.now() });
    await B.store.put({ ...fb, content: fb.content.replace(/estimated_minutes: \d+/, 'estimated_minutes: 45'), dirty: true, mtime: Date.now() });

    await ma.sync();
    await mb.sync();
    await ma.sync();

    for (const d of [A, B]) {
      const c = d.files.get('/Inbox/Plan trip.md')!.content;
      expect(c).toContain('urgency_score: 5');
      expect(c).toContain('estimated_minutes: 45');
    }
  });

  it('a backup smart-merges .hacer.json and .zip files without losing local edits', async () => {
    const dev = makeDevice();
    const base = mkTask('Dentist');
    const localEdited = base.replace('urgency_score: 1', 'urgency_score: 4');
    const remoteEdited = base.replace(/estimated_minutes: \d+/, 'estimated_minutes: 60');
    await dev.store.put({ path: '/Inbox/Dentist.md', content: localEdited, rev: null, dirty: false, deleted: false, mtime: Date.now(), base });

    const backupJson = serializeBackup(
      buildBackup([
        { path: '/Inbox/Dentist.md', content: remoteEdited },
        { path: '/Inbox/New from phone.md', content: mkTask('New from phone') },
      ]),
    );
    const { items } = await previewRestore({ name: 'phone.hacer.json', text: backupJson }, dev.store, 'merge');
    const { stats } = await applyRestore(items, dev.store, 'merge');
    expect(stats.added).toBe(1);
    expect(stats.merged).toBe(1);
    expect(dev.files.get('/Inbox/New from phone.md')?.content).toContain('New from phone');
    expect(dev.files.get('/Inbox/Dentist.md')?.content).toContain('urgency_score: 4');
    expect(dev.files.get('/Inbox/Dentist.md')?.content).toContain('estimated_minutes: 60');

    // Also test uploading a .zip in replace mode
    const z = zip([{ name: '/Inbox/Only this.md', content: mkTask('Only this') }]);
    const preview = await previewRestore({ name: 'archive.zip', bytes: z }, dev.store, 'replace');
    const { stats: zStats } = await applyRestore(preview.items, dev.store, 'replace', preview.plan);
    expect(zStats.added).toBe(1);
    expect(zStats.removed).toBe(2);
    expect(dev.files.has('/Inbox/Dentist.md')).toBe(false); // never synced, so nothing to tell the cloud
    expect(dev.files.get('/Inbox/Only this.md')?.deleted).toBe(false);
  });
});
