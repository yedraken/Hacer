// Settings → Sync: GitHub connection form, Backup / File active sync, live status panel, and Sync Logger.
import { useEffect, useRef, useState } from 'react';
import { platform } from '../adapters/platform';
import { downloadExport } from '../app/reset';
import type { Runtime } from '../app/runtime';
import { settings } from '../app/settings';
import {
  downloadBackupJson,
  fileSyncConfig,
  fileSyncNeedsWebPermission,
  linkAndroidFile,
  linkTauriTarget,
  linkWebFile,
  linkWebFolder,
  resumeWebFileSyncPermission,
  supportsWebFilePicker,
  supportsWebFolderPicker,
  syncUploadedBackup,
  tauriSyncSuggestions,
} from '../storage/fileSync';
import { checkGithub, createGithubRepo, githubRepo, parseRepo, parseRepoName, setGithubRepo, setGithubToken } from '../storage/github';
import { openExternal } from '../sync/dropboxAuth';
import { syncLog } from '../sync/syncLog';
import { useSettings, useSyncLog, useSyncStatus } from './hooks';
import { Toggle, btn, ghost, input, note } from './kit';

export function GitHubConnect({ onConnected }: { onConnected: () => void }) {
  const [token, setToken] = useState('');
  const [repo, setRepo] = useState(() => {
    const r = githubRepo();
    return r ? `${r.owner}/${r.name}` : '';
  });
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);
  const [busy, setBusy] = useState(false);

  const connect = async (repoText: string) => {
    const r = parseRepo(repoText);
    if (!token.trim() || !r) {
      setIsErr(true);
      return setMsg('Paste a token and a repository like yourname/hacer-tasks.');
    }
    setBusy(true);
    setIsErr(false);
    setMsg('Checking token and repository…');
    const c = await checkGithub(token.trim(), r);
    setBusy(false);
    if (!c.ok) {
      setIsErr(true);
      return setMsg(c.message);
    }
    await setGithubToken(token.trim());
    setGithubRepo({ ...r, branch: c.branch ?? 'main' });
    setToken('');
    setIsErr(false);
    setMsg(c.message || 'Connected. Your tasks are being committed to the repository…');
    onConnected();
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="github-connect">
      <p className="text-[15px] font-medium text-ink">Sync with a GitHub repository</p>
      <p className={note}>
        Every sync becomes a commit, so you get full history on GitHub. Works with an empty or existing private repo.
      </p>
      <ol className={`${note} list-decimal pl-5`}>
        <li>
          Make a{' '}
          <button
            type="button"
            className="underline text-ink"
            onClick={() => void openExternal('https://github.com/settings/personal-access-tokens/new')}
          >
            Fine-grained personal access token
          </button>{' '}
          (select your repo → Repository permissions → <b>Contents: Read and write</b>), or a Classic token with the <b>repo</b> scope.
        </li>
        <li>Paste the token and your repository below (e.g. <code>yourname/hacersync</code>), then tap Connect.</li>
      </ol>
      <input
        className={input}
        type="password"
        aria-label="GitHub token"
        placeholder="github_pat_… or ghp_…"
        autoComplete="off"
        spellCheck={false}
        value={token}
        onChange={(e) => setToken(e.target.value)}
      />
      <input
        className={input}
        aria-label="Repository"
        placeholder="yourname/hacer-tasks"
        autoCapitalize="off"
        spellCheck={false}
        value={repo}
        onChange={(e) => setRepo(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void connect(repo)} data-testid="github-connect-btn">
          {busy ? 'Checking…' : 'Connect'}
        </button>
        <button
          type="button"
          className={`${ghost} border border-rule`}
          disabled={busy || !token.trim()}
          onClick={async () => {
            setBusy(true);
            setIsErr(false);
            setMsg('Creating private repository…');
            const made = await createGithubRepo(token.trim(), parseRepoName(repo));
            setBusy(false);
            if (typeof made === 'string') {
              setIsErr(true);
              return setMsg(made);
            }
            setRepo(`${made.owner}/${made.name}`);
            await connect(`${made.owner}/${made.name}`);
          }}
        >
          Create a private repository
        </button>
      </div>
      <p className={note}>
        The token stays on this device{platform === 'web' ? ' (in this browser)' : ' (in its secure store)'} and is only sent to GitHub.
      </p>
      {msg && <p className={`text-[14px] ${isErr ? 'text-pen-red' : 'text-ink-soft'}`}>{msg}</p>}
    </div>
  );
}

/** Basic zero-account sync: link an active .hacer.json file or local folder, OR download/upload-merge backups. */
export function BackupFilePanel({ rt, connected, onConnected }: { rt: Runtime; connected: boolean; onConnected: () => void }) {
  const [tauriMode, setTauriMode] = useState<'file' | 'folder'>('file');
  const [tauriPath, setTauriPath] = useState(() => fileSyncConfig()?.target ?? '');
  const [suggestions, setSuggestions] = useState<[string, string][]>([]);
  const [needsPerm, setNeedsPerm] = useState(false);
  const [mergeMode, setMergeMode] = useState<'merge' | 'replace'>('merge');
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    if (platform === 'tauri') void tauriSyncSuggestions().then((s) => live && setSuggestions(s));
    if (platform === 'web') void fileSyncNeedsWebPermission().then((n) => live && setNeedsPerm(n));
    return () => {
      live = false;
    };
  }, [connected]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setIsErr(false);
    setMsg('');
    try {
      const m = await fn();
      if (m) setMsg(m);
    } catch (e) {
      const err = syncLog.recordError('Backup File', 'action', e);
      setIsErr(true);
      setMsg(err.hint ? `${err.message} ${err.hint}` : err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (file: File) => {
    await run(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const stats = await syncUploadedBackup({ name: file.name, bytes }, undefined, mergeMode);
      if (rt.mirror.isRunning) void rt.mirror.sync();
      const parts = [
        stats.added ? `${stats.added} added` : null,
        stats.merged ? `${stats.merged} merged` : null,
        stats.updated ? `${stats.updated} updated` : null,
        stats.removed ? `${stats.removed} removed` : null,
        stats.kept ? `${stats.kept} newer here, so kept` : null,
        `${stats.unchanged} unchanged`,
      ].filter(Boolean);
      return `Synced "${file.name}": ${parts.join(', ')}.`;
    });
  };

  const cfg = fileSyncConfig();

  return (
    <div className="flex flex-col gap-3" data-testid="backup-file-panel">
      {/* Active sync linking (when not connected yet, or when web permission needs a click to resume) */}
      {!connected && (
        <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3">
          <p className="text-[15px] font-medium text-ink">Active file / folder sync (no account needed)</p>
          <p className={note}>
            Link a <code>.hacer.json</code> sync file (or a Markdown folder) anywhere on this device — e.g. inside OneDrive, iCloud, Google Drive Desktop, Dropbox, or Syncthing — and Hacer syncs to it automatically.
          </p>

          {needsPerm && cfg && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ink/30 bg-paper-2 p-2">
              <span className="flex-1 text-[14px] text-ink">
                Previously linked to <b>{cfg.label}</b>. Grant browser permission to resume syncing:
              </span>
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const ok = await resumeWebFileSyncPermission();
                    if (!ok) throw new Error('Permission was not granted.');
                    setNeedsPerm(false);
                    onConnected();
                    return `Resumed active sync with ${cfg.label}.`;
                  })
                }
              >
                Resume file access
              </button>
            </div>
          )}

          {platform === 'tauri' && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Sync target type">
                {(
                  [
                    ['file', 'Single sync file (.hacer.json)'],
                    ['folder', 'Markdown folder'],
                  ] as const
                ).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={tauriMode === v}
                    onClick={() => setTauriMode(v)}
                    className={`min-h-10 rounded-full px-3 text-[14px] ${tauriMode === v ? 'bg-ink text-paper' : 'border border-rule text-ink-soft hover:bg-paper-2'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {suggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[13px] text-pencil">Quick pick:</span>
                  {suggestions.map(([label, dir]) => {
                    const suggested = tauriMode === 'file' ? `${dir}${dir.includes('\\') ? '\\' : '/'}hacer-sync.hacer.json` : dir;
                    return (
                      <button
                        key={dir}
                        type="button"
                        className="min-h-9 rounded-full border border-rule bg-paper px-3 text-[13px] text-ink hover:border-ink"
                        onClick={() => setTauriPath(suggested)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                className={input}
                aria-label="Sync file or folder path"
                placeholder={tauriMode === 'file' ? 'C:\\Users\\you\\OneDrive\\Hacer\\hacer-sync.hacer.json' : 'C:\\Users\\you\\OneDrive\\Hacer'}
                spellCheck={false}
                value={tauriPath}
                onChange={(e) => setTauriPath(e.target.value)}
              />
              <button
                type="button"
                className={`${btn} self-start`}
                disabled={busy || !tauriPath.trim()}
                data-testid="link-tauri-sync"
                onClick={() =>
                  void run(async () => {
                    const linked = await linkTauriTarget(tauriMode, tauriPath);
                    onConnected();
                    return `Linked ${linked.mode} "${linked.label}". Syncing now…`;
                  })
                }
              >
                {busy ? 'Linking…' : 'Link & start syncing'}
              </button>
            </div>
          )}

          {platform === 'capacitor' && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const linked = await linkAndroidFile(true);
                    onConnected();
                    return `Created and linked "${linked.label}". Syncing now…`;
                  })
                }
              >
                Create sync file (.hacer.json)
              </button>
              <button
                type="button"
                className={`${ghost} border border-rule`}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const linked = await linkAndroidFile(false);
                    onConnected();
                    return `Linked "${linked.label}". Syncing now…`;
                  })
                }
              >
                Pick existing sync file
              </button>
            </div>
          )}

          {platform === 'web' && (
            <div className="flex flex-col gap-2">
              {supportsWebFilePicker() || supportsWebFolderPicker() ? (
                <div className="flex flex-wrap gap-2">
                  {supportsWebFilePicker() && (
                    <>
                      <button
                        type="button"
                        className={btn}
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const linked = await linkWebFile(true);
                            onConnected();
                            return `Created and linked "${linked.label}". Syncing now…`;
                          })
                        }
                      >
                        Create sync file (.hacer.json)
                      </button>
                      <button
                        type="button"
                        className={`${ghost} border border-rule`}
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const linked = await linkWebFile(false);
                            onConnected();
                            return `Linked "${linked.label}". Syncing now…`;
                          })
                        }
                      >
                        Link existing file
                      </button>
                    </>
                  )}
                  {supportsWebFolderPicker() && (
                    <button
                      type="button"
                      className={`${ghost} border border-rule`}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const linked = await linkWebFolder();
                          onConnected();
                          return `Linked folder "${linked.label}". Syncing now…`;
                        })
                      }
                    >
                      Link local folder
                    </button>
                  )}
                </div>
              ) : (
                <p className={note}>
                  This browser doesn’t support live file linking (Chrome/Edge and the Windows/Android apps do). Use Manual Backup & Upload below — it works everywhere.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Universal manual Backup / Upload-Merge — always available, zero setup */}
      <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="manual-backup">
        <p className="text-[15px] font-medium text-ink">Manual backup & upload sync</p>
        <p className={note}>
          Download all your tasks, notes, projects and habits as one file, or upload a <code>.hacer.json</code> or <code>.zip</code> backup from another device to merge it in.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={btn}
            disabled={busy}
            data-testid="download-backup-json"
            onClick={() =>
              void run(async () => {
                const { name, count } = await downloadBackupJson();
                return `Saved "${name}" (${count} files).`;
              })
            }
          >
            Download backup (.hacer.json)
          </button>
          <button
            type="button"
            className={`${ghost} border border-rule`}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const count = await downloadExport();
                return `Saved Markdown archive (.zip, ${count} files).`;
              })
            }
          >
            Download .zip archive
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-2">
          <select
            aria-label="Upload sync mode"
            className={`${input} w-auto`}
            value={mergeMode}
            onChange={(e) => setMergeMode(e.target.value as 'merge' | 'replace')}
          >
            <option value="merge">Smart merge (keep both devices’ edits)</option>
            <option value="replace">Replace this device from backup</option>
          </select>
          <button
            type="button"
            className={`${ghost} border border-rule`}
            disabled={busy}
            data-testid="upload-backup-btn"
            onClick={() => uploadInput.current?.click()}
          >
            Upload & sync backup file…
          </button>
          <input
            ref={uploadInput}
            type="file"
            accept=".json,.hacer.json,.zip,application/json,application/zip"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void handleUpload(f);
            }}
          />
        </div>
      </div>

      {msg && <p className={`text-[14px] ${isErr ? 'text-pen-red' : 'text-ink-soft'}`} data-testid="backup-msg">{msg}</p>}
    </div>
  );
}

const ago = (t: number | null) => {
  if (!t) return 'not yet';
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString();
};

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Last synced, changes waiting, test connection, error banner, when it syncs, and Wi-Fi option. */
export function SyncStatusPanel({ rt }: { rt: Runtime }) {
  const s = useSettings();
  const status = useSyncStatus();
  const { lastError } = useSyncLog();
  const [last, setLast] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; detail?: string } | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const [l, p] = await Promise.all([rt.mirror.lastSync(), rt.mirror.pendingCount()]);
      if (live) (setLast(l), setPending(p), tick((n) => n + 1));
    };
    void load();
    const t = setInterval(load, 5_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [rt, status]);

  const targetSummary =
    rt.cloud.name === 'GitHub'
      ? (() => {
          const r = githubRepo();
          return r ? `${r.owner}/${r.name} · ${r.branch}` : null;
        })()
      : rt.cloud.name === 'Backup File'
        ? (() => {
            const c = fileSyncConfig();
            return c ? `${c.mode === 'folder' ? 'Folder' : 'File'}: ${c.target || c.label}` : null;
          })()
        : null;

  const when =
    rt.cloud.name === 'Dropbox'
      ? 'Changes from other devices arrive within seconds while Hacer is open.'
      : rt.cloud.name === 'GitHub'
        ? 'Checks GitHub for changes every minute while Hacer is open.'
        : rt.cloud.name === 'Backup File'
          ? 'Watches the linked file/folder while Hacer is open.'
          : 'Checks for changes every 30 seconds while Hacer is open.';

  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="sync-panel">
      {targetSummary && <p className="truncate text-[13px] font-medium text-ink-soft">{targetSummary}</p>}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div>
          <p className={`text-[15px] font-semibold ${status === 'error' ? 'text-pen-red' : 'text-ink'}`}>
            {status === 'syncing'
              ? 'Syncing…'
              : status === 'waiting'
                ? 'Waiting for Wi-Fi'
                : status === 'idle'
                  ? 'Up to date'
                  : status === 'offline'
                    ? 'Offline'
                    : status === 'locked'
                      ? 'Locked'
                      : status === 'error'
                        ? 'Problem'
                        : 'Off'}
          </p>
          <p className="text-[12px] text-pencil">status</p>
        </div>
        <div>
          <p className="text-[15px] font-semibold text-ink">{ago(last)}</p>
          <p className="text-[12px] text-pencil">last synced</p>
        </div>
        <div>
          <p className="text-[15px] font-semibold text-ink">{pending}</p>
          <p className="text-[12px] text-pencil">waiting to send</p>
        </div>
      </div>

      {lastError && (status === 'error' || status === 'offline') && (
        <div className="rounded-lg border border-pen-red/40 bg-paper p-2.5 text-[13px]" data-testid="sync-error-banner">
          <p className="font-medium text-pen-red">{lastError.message}</p>
          {lastError.detail && lastError.detail !== lastError.message && <p className="mt-0.5 text-ink-soft">{lastError.detail}</p>}
          {lastError.hint && <p className="mt-1 text-ink">{lastError.hint}</p>}
        </div>
      )}

      <label className="flex flex-col gap-1 text-[14px] text-ink">
        Check for changes from your other devices
        <select className={input} aria-label="Check for changes" value={s.syncEvery} onChange={(e) => void settings.update({ syncEvery: Number(e.target.value) as typeof s.syncEvery })} data-testid="sync-every">
          <option value={0}>
            As soon as possible
            {rt.cloud.name === 'Dropbox' ? ' (within seconds)' : rt.cloud.name === 'GitHub' ? ' (every minute)' : rt.cloud.name === 'Backup File' ? ' (every few seconds)' : ' (every 30 seconds)'}
          </option>
          <option value={60}>Every minute</option>
          <option value={300}>Every 5 minutes</option>
          <option value={900}>Every 15 minutes</option>
          <option value={3600}>Every hour</option>
          <option value={-1}>Only when I tap Sync now</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[14px] text-ink">
        Send my changes
        <select className={input} aria-label="Send my changes" value={s.syncSendAfter} onChange={(e) => void settings.update({ syncSendAfter: Number(e.target.value) as typeof s.syncSendAfter })} data-testid="sync-send">
          <option value={3}>3 seconds after I stop editing</option>
          <option value={30}>30 seconds after I stop editing</option>
          <option value={300}>5 minutes after I stop editing</option>
          <option value={-1}>Only when I leave the app{s.syncEvery === -1 ? ' (off: sync is manual)' : ''}</option>
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} disabled={status === 'syncing'} onClick={() => void rt.mirror.sync()} data-testid="sync-now">
          {status === 'syncing' ? 'Syncing…' : 'Sync now'}
        </button>
        {rt.cloud.testConnection && (
          <button
            type="button"
            className={`${ghost} border border-rule`}
            disabled={testing || status === 'syncing'}
            data-testid="test-sync"
            onClick={async () => {
              setTesting(true);
              setTestResult(null);
              try {
                const res = await rt.cloud.testConnection!();
                setTestResult(res);
              } finally {
                setTesting(false);
              }
            }}
          >
            {testing ? 'Testing…' : 'Test read & write'}
          </button>
        )}
        <span className="text-[13px] text-pencil">{s.syncEvery === -1 ? 'Manual: nothing syncs until you tap this.' : s.syncEvery === 0 ? when : 'Also syncs when you open or leave the app.'}</span>
      </div>
      {testResult && (
        <div className={`rounded-lg border p-2 text-[13px] ${testResult.ok ? 'border-rule bg-paper text-ink' : 'border-pen-red/40 bg-paper text-pen-red'}`} data-testid="sync-test-result">
          <p className="font-medium">{testResult.ok ? `✓ ${testResult.message}` : `✕ ${testResult.message}`}</p>
          {testResult.detail && <p className="mt-0.5 text-ink-soft">{testResult.detail}</p>}
        </div>
      )}
      <p className={note}>Two devices editing the same task are merged field by field; desktop “conflicted copy” files are folded back in automatically. Less frequent syncing saves battery and data; the risk is seeing a change from another device later.</p>
      {platform === 'capacitor' && <Toggle on={s.syncWifiOnly} onChange={(v) => void settings.update({ syncWifiOnly: v }).then(() => rt.mirror.sync())} label="Sync only on Wi-Fi" hint="Changes wait on this phone until you’re on Wi-Fi." />}
    </div>
  );
}

/** Persistent, copyable Sync Log panel so users can see exactly what Dropbox / Google / GitHub / File sync is doing. */
export function SyncLogPanel({ provider }: { provider: string }) {
  const { entries, lastError } = useSyncLog();
  const status = useSyncStatus();
  const [open, setOpen] = useState(!!lastError);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (lastError) setOpen(true);
  }, [lastError]);

  const recent = [...entries].reverse().slice(0, 60);

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="sync-log">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="flex flex-1 items-center gap-2 text-left text-[15px] font-medium text-ink"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          data-testid="sync-log-toggle"
        >
          <span>Sync log</span>
          <span className="text-[12px] font-normal text-pencil">({entries.length})</span>
          {lastError && <span className="rounded-full bg-pen-red/15 px-2 py-0.5 text-[11px] font-medium text-pen-red">1 error</span>}
        </button>
        <button
          type="button"
          className={`${ghost} min-h-9 px-2 text-[13px]`}
          disabled={!entries.length}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(syncLog.formatText({ platform, provider, status }));
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              /* clipboard unavailable */
            }
          }}
        >
          {copied ? 'Copied' : 'Copy log'}
        </button>
        <button
          type="button"
          className={`${ghost} min-h-9 px-2 text-[13px]`}
          disabled={!entries.length && !lastError}
          onClick={() => syncLog.clear()}
        >
          Clear
        </button>
      </div>

      {lastError && !open && (
        <p className="text-[13px] text-pen-red">
          Last error ({lastError.provider}): {lastError.message}
        </p>
      )}

      {open && (
        <div className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-rule bg-paper p-2 font-mono text-[12px]">
          {recent.length === 0 ? (
            <p className="text-pencil">No sync events yet. Connect a provider or tap Sync now.</p>
          ) : (
            recent.map((e) => (
              <div key={e.id} className="border-b border-rule/50 pb-1 last:border-0 last:pb-0">
                <div className="flex flex-wrap gap-x-1.5">
                  <span className="text-pencil">{fmtTime(e.at)}</span>
                  <span className={e.level === 'error' ? 'font-semibold text-pen-red' : e.level === 'warn' ? 'font-semibold text-ink' : 'text-pencil'}>
                    [{e.provider}/{e.op}]
                  </span>
                  <span className={e.level === 'error' ? 'text-pen-red' : 'text-ink'}>{e.message}</span>
                </div>
                {e.detail && <p className="pl-4 text-[11px] text-ink-soft">{e.detail}</p>}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
