// Settings → Sync: the GitHub connection form and the live sync status panel.
import { useEffect, useState } from 'react';
import { platform } from '../adapters/platform';
import { settings } from '../app/settings';
import type { Runtime } from '../app/runtime';
import { checkGithub, createGithubRepo, githubRepo, parseRepo, setGithubRepo, setGithubToken } from '../storage/github';
import { useSettings, useSyncStatus } from './hooks';
import { Toggle, btn, ghost, input, note } from './kit';

export function GitHubConnect({ onConnected }: { onConnected: () => void }) {
  const [token, setToken] = useState('');
  const [repo, setRepo] = useState(() => {
    const r = githubRepo();
    return r ? `${r.owner}/${r.name}` : '';
  });
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const connect = async (repoText: string) => {
    const r = parseRepo(repoText);
    if (!token.trim() || !r) return setMsg('Paste a token and a repository like yourname/hacer-tasks.');
    setBusy(true);
    const c = await checkGithub(token.trim(), r);
    setBusy(false);
    if (!c.ok) return setMsg(c.message);
    await setGithubToken(token.trim());
    setGithubRepo({ ...r, branch: c.branch ?? 'main' });
    setToken('');
    setMsg('Connected. Your tasks are being committed to the repository…');
    onConnected();
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="github-connect">
      <p className="text-[15px] font-medium text-ink">Sync with a GitHub repository</p>
      <p className={note}>
        Every sync becomes a commit, so you get full history on GitHub. Make a token at GitHub → Settings → Developer settings → Fine-grained tokens, give it access to one repository with <b>Contents: Read and write</b>
        {' '}(and Administration: write if you want Hacer to create the repository).
      </p>
      <input className={input} type="password" aria-label="GitHub token" placeholder="github_pat_…" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
      <input className={input} aria-label="Repository" placeholder="yourname/hacer-tasks" autoCapitalize="off" spellCheck={false} value={repo} onChange={(e) => setRepo(e.target.value)} />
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
            const made = await createGithubRepo(token.trim(), parseRepo(repo)?.name ?? 'hacer-tasks');
            setBusy(false);
            if (typeof made === 'string') return setMsg(made);
            setRepo(`${made.owner}/${made.name}`);
            await connect(`${made.owner}/${made.name}`);
          }}
        >
          Create a private repository
        </button>
      </div>
      <p className={note}>The token stays on this device{platform === 'web' ? ' (in this browser)' : ' (in its secure store)'} and is only sent to GitHub.</p>
      {msg && <p className="text-[14px] text-ink-soft">{msg}</p>}
    </div>
  );
}

const ago = (t: number | null) => {
  if (!t) return 'not yet';
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString();
};

/** Last synced, changes waiting, when it syncs, and the Wi-Fi option. */
export function SyncStatusPanel({ rt }: { rt: Runtime }) {
  const s = useSettings();
  const status = useSyncStatus();
  const [last, setLast] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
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
  const when =
    rt.cloud.name === 'Dropbox'
      ? 'Changes from other devices arrive within seconds while Hacer is open.'
      : rt.cloud.name === 'GitHub'
        ? 'Checks GitHub for changes every minute while Hacer is open.'
        : 'Checks for changes every 30 seconds while Hacer is open.';
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="sync-panel">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div>
          <p className="text-[15px] font-semibold text-ink">{status === 'syncing' ? 'Syncing…' : status === 'waiting' ? 'Waiting for Wi-Fi' : status === 'idle' ? 'Up to date' : status === 'offline' ? 'Offline' : status === 'locked' ? 'Locked' : status === 'error' ? 'Problem' : 'Off'}</p>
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
      <p className={note}>
        Your changes are sent 3 seconds after you stop editing, and again when you leave or minimise the app. {when} Two devices editing the same task are merged field by field; desktop “conflicted copy” files are folded back in automatically.
      </p>
      {platform === 'capacitor' && <Toggle on={s.syncWifiOnly} onChange={(v) => void settings.update({ syncWifiOnly: v }).then(() => rt.mirror.sync())} label="Sync only on Wi-Fi" hint="Changes wait on this phone until you’re on Wi-Fi." />}
    </div>
  );
}
