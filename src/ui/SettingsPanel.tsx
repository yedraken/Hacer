import { useEffect, useState } from 'react';
import { canRememberKeys, keyVault } from '../ai/keyVault';
import { testProvider } from '../ai/llm';
import { PROVIDERS, PROVIDER_ORDER, detectProvider, isSafeBaseUrl, keyLooksValid, type ProviderId } from '../ai/providers';
import { platform } from '../adapters/platform';
import type { Runtime } from '../app/runtime';
import { phraseProblem, settings, type AppSettings, type PaperStyle, type Theme } from '../app/settings';
import { cloudApps, dropboxAppKey, setCloudApps } from '../config';
import { connectDropbox, finishDropboxCode, prefersCodeSignIn, redirectUri, startDropboxCode } from '../sync/dropboxAuth';
import { switchCloud } from '../app/runtime';
import { BackupFilePanel, GitHubConnect, SyncLogPanel, SyncStatusPanel } from './SyncExtras';
import { VoiceCheck } from './VoiceCheck';
import { DROPS, FOCUS_LIMITS } from '../core';
import { ICS_TARGET, listCalendars } from '../app/calendarSync';
import { Segmented, Toggle, btn, ghost, input, note, section } from './kit';
import { WrongPassphraseError, passphraseProblem } from '../sync/crypto';
import { exportIcs, feedBlocked, stopCalendarFeed } from '../app/calendarFeed';
import { tasksFromFiles } from '../app/taskService';
import { localDb } from '../storage/db';
import { Copy, ICON } from './icons';
import { encryption } from '../sync/encryption';
import { googleAuth, googleConfigured } from '../sync/googleAuth';
import { syncLog } from '../sync/syncLog';
import { useConfiguredProviders, useEncryption, useSettings, useSyncStatus } from './hooks';

const h3 = 'text-[17px] font-semibold leading-tight text-ink';

export function KeysSection() {
  const s = useSettings();
  const configured = useConfiguredProviders();
  const [key, setKey] = useState('');
  const [provider, setProvider] = useState<ProviderId>('groq');
  // Picked by hand: a pasted key never overrides the choice (formats overlap, e.g. "sk-…").
  const [picked, setPicked] = useState(false);
  const [remember, setRemember] = useState(canRememberKeys);
  const [msg, setMsg] = useState<Partial<Record<ProviderId | 'add', string>>>({});
  const detected = key ? detectProvider(key) : null;
  useEffect(() => {
    if (detected && !picked) setProvider(detected);
  }, [detected, picked]);
  const chosen = provider;
  const formatOk = !key || keyLooksValid(chosen, key);

  const ai = s.ai;
  const setAi = (patch: Partial<typeof ai>) => void settings.update({ ai: { ...ai, ...patch } });

  const add = async () => {
    if (!key.trim()) return;
    if (chosen === 'custom' && (!isSafeBaseUrl(ai.custom.baseUrl) || !ai.custom.model)) {
      setMsg({ add: 'Enter an https base URL and a model for the custom provider first.' });
      return;
    }
    await keyVault.set(chosen, key, remember);
    setKey(''); // the field is cleared at once; the key is never shown again
    const patch: Partial<typeof ai> = {};
    if (!ai.triageProvider || !keyVault.has(ai.triageProvider)) patch.triageProvider = chosen;
    if ((!ai.sttProvider || !keyVault.has(ai.sttProvider)) && PROVIDERS[chosen].sttModel) patch.sttProvider = chosen;
    setAi(patch);
    setMsg({ add: `${PROVIDERS[chosen].label} key added${canRememberKeys ? (remember ? ' and stored in this device’s secure keystore.' : ' for this session only.') : ' for this tab only.'}` });
  };

  const sttChoices = configured.filter((id) => (id === 'custom' ? !!ai.custom.sttModel : !!PROVIDERS[id].sttModel));

  return (
    <div className={section}>
      <h3 className={h3}>AI keys</h3>
      <p className={note}>
        Keys stay on this device. They are sent only to the provider they belong to, never synced to Dropbox, never written into task files, never logged, and never shown again after you add them.{' '}
        {canRememberKeys ? 'If you choose “Remember”, the key goes into the system keystore (Windows Credential Manager or Android Keystore).' : 'In a browser they are kept in memory only and are gone when you close the tab.'}
      </p>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        autoComplete="off"
      >
        <div className="flex gap-2">
          <select aria-label="Provider" className={`${input} w-auto max-w-[45%]`} value={chosen} onChange={(e) => (setProvider(e.target.value as ProviderId), setPicked(true))}>
            {PROVIDER_ORDER.map((id) => (
              <option key={id} value={id}>
                {PROVIDERS[id].label} ({PROVIDERS[id].keyHint})
              </option>
            ))}
          </select>
          <input
            className={input}
            type="password"
            aria-label="API key"
            data-testid="api-key"
            name="no-autofill-key"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            placeholder={PROVIDERS[chosen].keyHint}
            value={key}
            onChange={(e) => setKey(e.target.value.trim())}
          />
        </div>
        {chosen === 'custom' && (
          <div className="grid gap-2 md:grid-cols-3">
            <input className={input} aria-label="Base URL" placeholder="https://api.example.com/v1" value={ai.custom.baseUrl} onChange={(e) => setAi({ custom: { ...ai.custom, baseUrl: e.target.value.trim() } })} />
            <input className={input} aria-label="Model" placeholder="model name" value={ai.custom.model} onChange={(e) => setAi({ custom: { ...ai.custom, model: e.target.value.trim() } })} />
            <input className={input} aria-label="Speech model (optional)" placeholder="speech model (optional)" value={ai.custom.sttModel} onChange={(e) => setAi({ custom: { ...ai.custom, sttModel: e.target.value.trim() } })} />
          </div>
        )}
        {detected && detected !== chosen && (
          <p className={note}>
            This looks like a key for {PROVIDERS[detected].label}.{' '}
            <button type="button" className="underline" onClick={() => (setProvider(detected), setPicked(true))}>
              Use {PROVIDERS[detected].label}
            </button>
          </p>
        )}
        {!formatOk && <p className="text-[14px] text-ink-soft">{PROVIDERS[chosen].label} keys usually look like “{PROVIDERS[chosen].keyHint}”. If yours is different, you can still add it, and “Test” will check it.</p>}
        <div className="flex flex-wrap items-center gap-3">
          {canRememberKeys && <Toggle on={remember} onChange={setRemember} label="Remember on this device" />}
          <button type="submit" className={btn} disabled={!key}>
            Add key
          </button>
          {PROVIDERS[chosen].keysUrl && (
            <a className="min-h-12 content-center text-[14px] text-ink-soft underline" href={PROVIDERS[chosen].keysUrl} target="_blank" rel="noreferrer noopener">
              Get a {PROVIDERS[chosen].label} key
            </a>
          )}
        </div>
        {msg.add && <p className={note}>{msg.add}</p>}
      </form>

      {configured.length > 0 && (
        <ul className="flex flex-col gap-2" data-testid="configured-keys">
          {configured.map((id) => (
            <li key={id} className="rounded-lg border border-rule bg-card p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-[16px] font-medium text-ink">{PROVIDERS[id].label}</span>
                <span className="text-[13px] text-pencil">key added · hidden</span>
                <button
                  type="button"
                  className={ghost}
                  onClick={async () => {
                    setMsg((m) => ({ ...m, [id]: 'Testing…' }));
                    const r = await testProvider(id, settings.get().ai);
                    setMsg((m) => ({ ...m, [id]: { ok: 'Works.', 'bad-key': 'Key rejected.', 'bad-reply': 'Reached it, but the model reply wasn’t usable. Try another model.', offline: 'Couldn’t reach it (offline, wrong URL or model).' }[r] }));
                  }}
                >
                  Test
                </button>
                <button type="button" className={`${ghost} text-pen-red`} onClick={() => void keyVault.remove(id)}>
                  Remove
                </button>
              </div>
              {id !== 'custom' && (
                <input
                  className={`${input} mt-2`}
                  aria-label={`${PROVIDERS[id].label} model`}
                  placeholder={`Model (default ${PROVIDERS[id].defaultModel})`}
                  value={ai.models[id] ?? ''}
                  onChange={(e) => setAi({ models: { ...ai.models, [id]: e.target.value.trim() || undefined } })}
                />
              )}
              {msg[id] && <p className={`${note} mt-1`}>{msg[id]}</p>}
            </li>
          ))}
        </ul>
      )}

      {configured.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          <label className={note}>
            Use for sorting tasks
            <select className={`${input} mt-1`} value={ai.triageProvider ?? ''} onChange={(e) => setAi({ triageProvider: (e.target.value || null) as ProviderId | null })}>
              {configured.map((id) => (
                <option key={id} value={id}>
                  {PROVIDERS[id].label}
                </option>
              ))}
            </select>
          </label>
          <label className={note}>
            Use for speech-to-text (when the device can’t)
            <select className={`${input} mt-1`} value={ai.sttProvider ?? ''} onChange={(e) => setAi({ sttProvider: (e.target.value || null) as ProviderId | null })}>
              <option value="">None</option>
              {sttChoices.map((id) => (
                <option key={id} value={id}>
                  {PROVIDERS[id].label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {configured.length > 1 && (
        <button type="button" className={`${ghost} self-start text-pen-red`} onClick={() => void keyVault.clearAll()}>
          Remove all keys
        </button>
      )}
    </div>
  );
}

/** Windows: which offline engine turns speech into text. */
function WindowsSpeech() {
  const s = useSettings();
  const [found, setFound] = useState<string | null | undefined>(undefined);
  const [path, setPath] = useState(s.handyPath);
  const look = async (custom: string) => {
    const { invoke } = await import('@tauri-apps/api/core');
    setFound((await invoke<string | null>('handy_find', { custom: custom || null }).catch(() => null)) ?? null);
  };
  useEffect(() => void look(s.handyPath), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex flex-col gap-2" data-testid="win-speech">
      <Segmented<AppSettings['winSpeech']>
        label="Speech engine"
        value={s.winSpeech}
        options={[
          ['auto', 'Automatic'],
          ['handy', 'Handy'],
          ['builtin', 'Built-in'],
        ]}
        onChange={(v) => void settings.update({ winSpeech: v })}
      />
      <p className={note}>
        {found
          ? `Handy found (${found}). The mic button starts and stops Handy, and its text comes back into Hacer. Keep Handy’s paste method on Ctrl+V. Handy’s own shortcut also works in any Hacer text box.`
          : found === null
            ? 'Handy isn’t installed, or isn’t in the usual place. Get it from handy.computer, or say where handy.exe is below. Until then the built-in model is used.'
            : 'Looking for Handy…'}
      </p>
      {found === null && (
        <label className={note}>
          Where handy.exe is
          <input
            className={`${input} mt-1`}
            placeholder="C:\Users\you\AppData\Local\Handy\handy.exe"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onBlur={() => void settings.update({ handyPath: path.trim() }).then(() => look(path.trim()))}
          />
        </label>
      )}
    </div>
  );
}

export function VoiceSection() {
  const s = useSettings();
  const [phrase, setPhrase] = useState(s.wake.phrase);
  const problem = phraseProblem(phrase);
  const set = (patch: Partial<typeof s.wake>) => void settings.update({ wake: { ...s.wake, ...patch } });
  return (
    <div className={section}>
      <h3 className={h3}>Voice & catchphrase</h3>
      {platform === 'tauri' && <WindowsSpeech />}
      {platform === 'tauri' && <VoiceCheck />}
      <p className={note}>Hold the mic (or Space on an empty line) and talk. Or turn on a catchphrase and just say it, followed by your task: “{s.wake.phrase}, create a budget due tomorrow hashtag finance”.</p>
      <Toggle on={s.wake.enabled} onChange={(v) => set({ enabled: v && !problem })} label="Listen for a catchphrase" />
      <label className={note}>
        Catchphrase
        <input
          className={`${input} mt-1`}
          data-testid="wake-phrase"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          onBlur={() => !phraseProblem(phrase) && set({ phrase: phrase.trim() })}
          placeholder="hey notebook"
        />
      </label>
      {problem && <p className="text-[14px] text-pen-red">{problem}</p>}
      {platform !== 'web' && <Toggle on={s.wake.background} onChange={(v) => set({ background: v })} label="Keep listening when the app is in the background" />}
      <p className={note}>
        {platform === 'web'
          ? 'In a browser this works only while this tab is open, and Chrome/Edge send what the mic hears to their speech service while listening. The Windows and Android apps listen on-device instead.'
          : platform === 'tauri'
            ? 'Listening happens on this computer with an offline speech model. Nothing is sent anywhere until you say the phrase, and then only to the speech-to-text provider you picked (or nowhere, if the offline model transcribes it).'
            : 'Android shows a small “Listening for your catchphrase” notification while it runs; that is required for background microphone use. Listening happens on the phone with an offline model.'}
      </p>
    </div>
  );
}

export function AppearanceSection() {
  const s = useSettings();
  return (
    <div className={section}>
      <h3 className={h3}>Paper</h3>
      <div className="flex gap-1" role="radiogroup" aria-label="Theme">
        {(['auto', 'light', 'night'] as Theme[]).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={s.theme === t} onClick={() => void settings.update({ theme: t })} className={`min-h-12 rounded-full px-4 text-[15px] ${s.theme === t ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
            {t === 'auto' ? 'Follow system' : t === 'light' ? 'Day' : 'Night'}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Background">
        {(['ruled', 'dotted', 'plain'] as PaperStyle[]).map((p) => (
          <button key={p} type="button" role="radio" aria-checked={s.paper === p} data-testid={`paper-${p}`} onClick={() => void settings.update({ paper: p })} className={`min-h-12 rounded-full px-4 text-[15px] ${s.paper === p ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
            {p === 'ruled' ? 'Lined notebook' : p === 'dotted' ? 'Dotted' : 'Plain, no lines'}
          </button>
        ))}
      </div>
      <Toggle on={s.showCreatedAgo} onChange={(v) => void settings.update({ showCreatedAgo: v })} label="Show how long ago tasks were added" />
    </div>
  );
}

export function PlatformSection() {
  const s = useSettings();
  const [hk, setHk] = useState(s.hotkeys);
  const [hkMsg, setHkMsg] = useState('');
  if (platform === 'capacitor')
    return (
      <div className={section}>
        <h3 className={h3}>Android</h3>
        <Toggle on={s.quickCaptureNotification} onChange={(v) => void settings.update({ quickCaptureNotification: v })} label="Quick-capture notification" />
        <p className={note}>Keeps a small notification with an “Add task” box you can type into without opening the app. Widgets (task list and “The One Thing”) are in your launcher’s widget list.</p>
      </div>
    );
  if (platform !== 'tauri') return <p className={note}>Install the Windows or Android app for hotkeys, widgets and reminders that ring when Hacer is closed.</p>;
  return (
    <div className={section}>
      <h3 className={h3}>Windows</h3>
      <Toggle on={s.autostart} onChange={(v) => void settings.update({ autostart: v })} label="Start with Windows (in the tray)" hint="Needed for digests and reminders when the window is closed. If you quit Hacer, they stop." />
      <label className={note}>
        Quick add (press)
        <input className={`${input} mt-1`} value={hk.quickAdd} onChange={(e) => setHk({ ...hk, quickAdd: e.target.value })} />
      </label>
      <label className={note}>
        Voice (hold)
        <input className={`${input} mt-1`} value={hk.voice} onChange={(e) => setHk({ ...hk, voice: e.target.value })} />
      </label>
      <p className={note}>“The One Thing” mini-window: Ctrl+Shift+1, or from the tray.</p>
      <button
        type="button"
        className={`${btn} self-start`}
        onClick={async () => {
          const { invoke } = await import('@tauri-apps/api/core');
          try {
            await invoke('set_hotkeys', hk);
            await settings.update({ hotkeys: hk });
            setHkMsg('Hotkeys updated.');
          } catch (e) {
            setHkMsg(`Couldn’t register: ${String(e)}`);
          }
        }}
      >
        Apply hotkeys
      </button>
      {hkMsg && <p className={note}>{hkMsg}</p>}
    </div>
  );
}

export function FocusSection() {
  const s = useSettings();
  return (
    <div className={section}>
      <h3 className={h3}>Focus</h3>
      <p className={note}>How many tasks fit on Today. Anything past the limit waits in the backlog.</p>
      <div className="flex gap-1" role="radiogroup" aria-label="Today's focus limit" data-testid="focus-limit">
        {FOCUS_LIMITS.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={s.focusLimit === n} onClick={() => void settings.update({ focusLimit: n as AppSettings['focusLimit'] })} className={`min-h-12 min-w-12 rounded-full px-3 text-[15px] ${s.focusLimit === n ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
            {n}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[15px] text-ink">When you finish a task</p>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Done tasks" data-testid="done-stay">
        {(
          [
            ['hide', 'Hide it'],
            ['day', 'Keep it crossed out until tomorrow'],
            ['keep', 'Keep it until I clear'],
          ] as const
        ).map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={s.doneStay === v} onClick={() => void settings.update({ doneStay: v, ...(v === 'keep' ? { doneClearedAt: Date.now() } : {}) })} className={`min-h-12 rounded-full px-4 text-[15px] ${s.doneStay === v ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
            {l}
          </button>
        ))}
      </div>
      <p className={note}>Crossed-out tasks stay in Today, the Inbox and their project. Tap the box again to reopen one.</p>
    </div>
  );
}

export function SyncSection({ rt }: { rt: Runtime }) {
  const s = useSettings();
  const sync = useSyncStatus();
  const enc = useEncryption();
  const [connected, setConnected] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgErr, setMsgErr] = useState(false);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [remember, setRemember] = useState(canRememberKeys);
  const [busy, setBusy] = useState(false);
  const provider = s.syncProvider;
  const [apps, setApps] = useState(cloudApps());
  const [ownKey, setOwnKey] = useState(false);
  const [codeFlow, setCodeFlow] = useState<{ verifier: string } | null>(null);
  const [code, setCode] = useState('');
  const [switching, setSwitching] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  useEffect(() => {
    let live = true;
    void rt.cloud.isConnected().then((c) => live && setConnected(c)).catch(() => live && setConnected(false));
    return () => {
      live = false;
    };
  }, [rt, provider, sync]);

  const available = provider === 'dropbox' ? !!dropboxAppKey() : provider === 'github' || provider === 'file' ? true : googleConfigured();
  const folder =
    provider === 'dropbox'
      ? 'Dropbox › Apps › (your app folder)'
      : provider === 'github'
        ? 'your GitHub repository'
        : provider === 'file'
          ? 'your linked backup file or folder'
          : 'My Drive › Hacer';

  const switchTo = async (p: AppSettings['syncProvider']) => {
    if (p === provider || switching) return;
    setSwitching(true);
    setMsg('');
    setMsgErr(false);
    setCodeFlow(null);
    setOwnKey(false);
    try {
      await switchCloud(rt, p);
    } catch (e) {
      setMsgErr(true);
      setMsg(e instanceof Error ? e.message : 'Couldn’t switch sync provider');
    } finally {
      setSwitching(false);
    }
  };

  const connected$ = () => {
    setConnected(true);
    setCodeFlow(null);
    setCode('');
    setMsgErr(false);
    const label = provider === 'dropbox' ? 'Dropbox' : provider === 'github' ? 'GitHub' : provider === 'file' ? 'your backup file' : 'Google Drive';
    setMsg(`Connected. Syncing your tasks with ${label}…`);
    void rt.mirror.start();
  };

  const connect = async (forceRedirect = false) => {
    setMsg('');
    setMsgErr(false);
    try {
      if (provider === 'dropbox') {
        if (!forceRedirect && prefersCodeSignIn()) {
          setCodeFlow(await startDropboxCode());
          return;
        }
        if (!(await connectDropbox())) return; // web navigates away and back
      } else if (provider === 'gdrive') {
        await googleAuth.signIn('drive');
      }
      connected$();
    } catch (e) {
      const err = syncLog.recordError(provider === 'dropbox' ? 'Dropbox' : 'Google Drive', 'connect', e);
      setMsgErr(true);
      setMsg(err.hint ? `${err.message} — ${err.hint}` : err.message);
    }
  };

  const finishCode = async () => {
    if (!codeFlow || !code.trim()) return;
    setMsg('');
    setMsgErr(false);
    try {
      await finishDropboxCode(code, codeFlow.verifier);
      connected$();
    } catch (e) {
      const err = syncLog.recordError('Dropbox', 'code', e);
      setMsgErr(true);
      setMsg(err.hint ? `${err.message} — ${err.hint}` : err.message);
    }
  };

  const enable = async () => {
    const problem = passphraseProblem(pass);
    if (problem) return (setMsgErr(true), setMsg(problem));
    if (pass !== pass2) return (setMsgErr(true), setMsg('The two passphrases don’t match.'));
    setBusy(true);
    setMsgErr(false);
    try {
      await encryption.enable(rt.cloud, pass, remember);
      await rt.service.renameAll(true); // re-upload everything encrypted, with id-based names
      await rt.mirror.sync();
      setPass('');
      setPass2('');
      setMsg('Encryption is on. Other devices will ask for this passphrase.');
    } catch (e) {
      setMsgErr(true);
      setMsg(e instanceof Error ? e.message : 'Could not turn on encryption');
    } finally {
      setBusy(false);
    }
  };

  const unlock = async () => {
    setBusy(true);
    setMsgErr(false);
    try {
      await encryption.unlock(pass, remember);
      setPass('');
      setMsg('Unlocked.');
    } catch (e) {
      setMsgErr(true);
      setMsg(e instanceof WrongPassphraseError ? 'That passphrase doesn’t match.' : 'Could not unlock.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setMsgErr(false);
    await encryption.disable(rt.cloud);
    await rt.service.renameAll(false); // plain Markdown with readable names again
    await rt.mirror.sync();
    setBusy(false);
    setMsg('Encryption is off. Files are plain Markdown again.');
  };

  const passInput = (value: string, set: (v: string) => void, label: string, testid: string) => (
    <input type="password" autoComplete="new-password" spellCheck={false} data-1p-ignore data-testid={testid} aria-label={label} placeholder={label} className={input} value={value} onChange={(e) => set(e.target.value)} />
  );

  const dbxRedirect = redirectUri();
  const webOrigin = typeof location !== 'undefined' ? location.origin : '';

  return (
    <div className={section}>
      <h3 className={h3}>Sync</h3>
      <>
        <p className={note}>Each task is a Markdown file in {folder}: Inbox, a folder per project under Projects, plus Incubator and Templates. Without sync, this device works on its own.</p>
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Cloud drive" data-testid="sync-provider">
          {(
            [
              ['file', 'Backup / File'],
              ['github', 'GitHub'],
              ['dropbox', 'Dropbox'],
              ['gdrive', 'Google Drive'],
            ] as const
          ).map(([p, label]) => (
            <button key={p} type="button" role="radio" aria-checked={provider === p} onClick={() => void switchTo(p)} className={`min-h-12 rounded-full px-4 text-[15px] ${provider === p ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
              {label}
            </button>
          ))}
        </div>

        {switching ? (
          <p className={note}>Switching…</p>
        ) : provider === 'file' ? (
          <>
            {connected && (
              <div className="flex flex-wrap items-center gap-3">
                <SyncStatusPanel rt={rt} />
                <span className={note}>Active sync linked</span>
                <button
                  type="button"
                  className={ghost}
                  onClick={async () => {
                    rt.mirror.stop();
                    await rt.cloud.disconnect();
                    await rt.mirror.reset();
                    await encryption.lock();
                    setConnected(false);
                  }}
                >
                  Unlink file / folder
                </button>
              </div>
            )}
            <BackupFilePanel rt={rt} connected={connected} onConnected={connected$} />
          </>
        ) : !available || ownKey ? (
          <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="own-app">
            <p className="text-[15px] font-medium text-ink">{provider === 'dropbox' ? 'Set up your Dropbox app' : 'Set up your Google OAuth client'}</p>
            {provider === 'dropbox' ? (
              <>
                <ol className={`${note} list-decimal pl-5`}>
                  <li>
                    Create a free app at <b>dropbox.com/developers/apps</b> (<b>Scoped access</b> → <b>App folder</b>).
                  </li>
                  <li>
                    Open the <b>Permissions</b> tab, tick ALL FOUR boxes: <code>files.metadata.read</code>, <code>files.metadata.write</code>, <code>files.content.read</code>, and <code>files.content.write</code> — then scroll down and click <b>Submit</b>!
                  </li>
                  <li>
                    Open the <b>Settings</b> tab, copy the <b>App key</b> (not secret), and paste it below. Code sign-in needs no Redirect URI; if you prefer browser redirect, add <code>{dbxRedirect}</code> under Redirect URIs.
                  </li>
                </ol>
                {platform !== 'capacitor' && (
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded border border-rule bg-paper px-2 py-1 text-[12px] text-ink">{dbxRedirect}</code>
                    <button
                      type="button"
                      className={`${ghost} min-h-9 border border-rule px-2 text-[13px]`}
                      onClick={() => {
                        void navigator.clipboard?.writeText(dbxRedirect);
                        setCopiedUri(true);
                        setTimeout(() => setCopiedUri(false), 1800);
                      }}
                    >
                      {copiedUri ? 'Copied' : 'Copy URI'}
                    </button>
                  </div>
                )}
                <input className={input} aria-label="Dropbox app key" placeholder="App key" spellCheck={false} autoCapitalize="off" value={apps.dropbox ?? ''} onChange={(e) => setApps({ ...apps, dropbox: e.target.value.trim() })} />
              </>
            ) : (
              <>
                <ol className={`${note} list-decimal pl-5`}>
                  <li>
                    In <b>console.cloud.google.com</b>, create/pick a project and enable <b>Google Drive API</b> (APIs &amp; Services → Library).
                  </li>
                  <li>
                    Under <b>OAuth consent screen</b>, if Publishing status is “Testing”, add your Google email under <b>Test users</b>.
                  </li>
                  <li>
                    Under <b>Credentials → Create OAuth client ID</b>, choose{' '}
                    {platform === 'web' ? (
                      <>
                        <b>Web application</b> and add <code>{webOrigin}</code> under Authorized JavaScript origins.
                      </>
                    ) : (
                      <>
                        <b>Desktop app</b> (works on both Windows and Android with no SHA-1 needed) and paste both its Client ID and Client secret below.
                      </>
                    )}
                  </li>
                </ol>
                {platform === 'web' && webOrigin && (
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded border border-rule bg-paper px-2 py-1 text-[12px] text-ink">{webOrigin}</code>
                    <button
                      type="button"
                      className={`${ghost} min-h-9 border border-rule px-2 text-[13px]`}
                      onClick={() => {
                        void navigator.clipboard?.writeText(webOrigin);
                        setCopiedUri(true);
                        setTimeout(() => setCopiedUri(false), 1800);
                      }}
                    >
                      {copiedUri ? 'Copied' : 'Copy origin'}
                    </button>
                  </div>
                )}
                {platform !== 'web' ? (
                  <>
                    <input className={input} aria-label="Google client ID" placeholder="…apps.googleusercontent.com" spellCheck={false} value={apps.googleDesktop ?? ''} onChange={(e) => setApps({ ...apps, googleDesktop: e.target.value.trim() })} />
                    <input className={input} aria-label="Google client secret" placeholder="Client secret (required by Google for Desktop OAuth clients)" spellCheck={false} value={apps.googleDesktopSecret ?? ''} onChange={(e) => setApps({ ...apps, googleDesktopSecret: e.target.value.trim() })} />
                  </>
                ) : (
                  <input className={input} aria-label="Google client ID" placeholder="…apps.googleusercontent.com" spellCheck={false} value={apps.googleWeb ?? ''} onChange={(e) => setApps({ ...apps, googleWeb: e.target.value.trim() })} />
                )}
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setCloudApps(apps);
                  setOwnKey(false);
                  setMsgErr(false);
                  setMsg('Saved. Now connect.');
                }}
              >
                Save
              </button>
              {ownKey && (
                <button type="button" className={ghost} onClick={() => setOwnKey(false)}>
                  Cancel
                </button>
              )}
            </div>
          </div>
        ) : codeFlow ? (
          <form
            className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3"
            data-testid="dropbox-code"
            onSubmit={(e) => {
              e.preventDefault();
              void finishCode();
            }}
          >
            <p className={note}>Dropbox opened in your browser requesting read + write access. Tap Allow, copy the code it shows, and paste it here.</p>
            <input className={input} aria-label="Dropbox code" placeholder="Paste the code" spellCheck={false} autoCapitalize="off" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={btn} disabled={!code.trim()}>
                Connect
              </button>
              <button type="button" className={ghost} onClick={() => void startDropboxCode().then(setCodeFlow)}>
                Open Dropbox again
              </button>
              <button type="button" className={ghost} onClick={() => setCodeFlow(null)}>
                Cancel
              </button>
            </div>
          </form>
        ) : !connected && provider === 'github' ? (
          <GitHubConnect onConnected={connected$} />
        ) : connected ? (
          <div className="flex flex-wrap items-center gap-3">
            <SyncStatusPanel rt={rt} />
            <span className={note}>Connected to {rt.cloud.name}</span>
            <button type="button" className={ghost} onClick={() => void rt.mirror.sync()}>
              Sync now
            </button>
            <button
              type="button"
              className={ghost}
              onClick={async () => {
                rt.mirror.stop();
                await rt.cloud.disconnect();
                await rt.mirror.reset();
                await encryption.lock();
                setConnected(false);
              }}
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <button type="button" className={`${btn} self-start`} onClick={() => void connect()} data-testid="connect-cloud">
              Connect {provider === 'dropbox' ? 'Dropbox' : 'Google Drive'}
            </button>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {provider === 'dropbox' && prefersCodeSignIn() && platform !== 'capacitor' && (
                <button type="button" className="text-[14px] text-ink-soft underline" onClick={() => void connect(true)}>
                  Sign in with browser redirect instead
                </button>
              )}
              {provider === 'dropbox' && !prefersCodeSignIn() && (
                <button type="button" className="text-[14px] text-ink-soft underline" onClick={() => void startDropboxCode().then(setCodeFlow).catch((e) => (setMsgErr(true), setMsg(String(e))))}>
                  Sign in with a code instead
                </button>
              )}
              <button type="button" className="text-[14px] text-ink-soft underline" onClick={() => setOwnKey(true)}>
                {provider === 'dropbox' ? 'Edit Dropbox app key & permissions guide' : 'Use my own Google client ID'}
              </button>
            </div>
          </div>
        )}

        {msg && (
          <p className={`text-[14px] ${msgErr ? 'text-pen-red' : 'text-ink-soft'}`} data-testid="sync-msg">
            {msg}
          </p>
        )}

        {connected && (
          <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="encryption">
            <p className="text-[16px] font-medium text-ink">Encryption {enc === 'unlocked' ? 'is on' : enc === 'locked' ? 'is on (locked)' : enc === 'off' ? 'is off' : ''}</p>
            <p className={note}>
              Encrypts every task before it leaves this device (AES-256, key made from your passphrase on the device). {rt.cloud.name} only sees scrambled files named by task id.
              The passphrase is never uploaded and can’t be recovered: if you forget it, the synced copy can’t be read (this device’s copy is still fine). Zapier drop files stay plain text.
            </p>
            {enc === 'off' && (
              <>
                {passInput(pass, setPass, 'Create a passphrase', 'pass1')}
                {passInput(pass2, setPass2, 'Type it again', 'pass2')}
                {pass && passphraseProblem(pass) && <p className="text-[14px] text-pen-red">{passphraseProblem(pass)}</p>}
                {canRememberKeys && <Toggle on={remember} onChange={setRemember} label="Remember on this device" />}
                <button type="button" className={`${btn} self-start`} disabled={busy || !pass} onClick={() => void enable()}>
                  Turn on encryption
                </button>
              </>
            )}
            {enc === 'locked' && (
              <>
                {passInput(pass, setPass, 'Passphrase', 'unlock-pass')}
                {canRememberKeys && <Toggle on={remember} onChange={setRemember} label="Remember on this device" />}
                <button type="button" className={`${btn} self-start`} disabled={busy || !pass} onClick={() => void unlock()}>
                  Unlock sync
                </button>
              </>
            )}
            {enc === 'unlocked' && (
              <button type="button" className={`${ghost} self-start text-pen-red`} disabled={busy} onClick={() => void disable()}>
                Turn off encryption
              </button>
            )}
          </div>
        )}

        <SyncLogPanel provider={rt.cloud.name} />

        {provider !== 'file' && (
          <p className={note}>
            Zapier / Make: have them create a plain .txt file in <code className="rounded bg-paper-2 px-1">{folder} › {DROPS}</code>. It becomes a task next time the app opens or gets focus.
            {provider === 'gdrive' && ' (Google Drive needs the full “drive” scope for this, because files made by Zapier are hidden from this app under the default scope.)'}
          </p>
        )}
      </>
    </div>
  );
}

export function CalendarSection({ rt }: { rt: Runtime }) {
  const s = useSettings();
  const enc = useEncryption();
  const [connected, setConnected] = useState(false);
  const [copied, setCopied] = useState(false);
  const [scope, setScope] = useState<'events' | 'dated'>('dated');
  useEffect(() => void rt.cloud.isConnected().then(setConnected), [rt]);
  const feed = s.calendarFeed;
  const setFeed = (patch: Partial<typeof feed>) => void settings.update({ calendarFeed: { ...feed, ...patch } });
  const encrypted = enc === 'unlocked' || enc === 'locked';

  return (
    <div className={section} data-testid="calendar-settings">
      <h3 className={h3}>Calendar</h3>
      <p className={note}>When something looks like a meeting or appointment (“dentist tomorrow at 3pm”):</p>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="When a task looks like an event" data-testid="calendar-mode">
        {(
          [
            ['auto', 'Add automatically'],
            ['ask', 'Ask me'],
            ['off', 'Never'],
          ] as const
        ).map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={s.calendarMode === v} onClick={() => void settings.update({ calendarMode: v })} className={`min-h-12 rounded-full px-4 text-[15px] ${s.calendarMode === v ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
            {label}
          </button>
        ))}
      </div>
      <CalendarPicker />
      <label className={note}>
        Calendar alert
        <select className={`${input} mt-1 w-auto`} value={s.calendarAlertMin ?? ''} onChange={(e) => void settings.update({ calendarAlertMin: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">None</option>
          <option value="10">10 min before</option>
          <option value="30">30 min before</option>
          <option value="60">1 hour before</option>
        </select>
      </label>
      <Toggle on={s.calendarShowBusy} onChange={(v) => void settings.update({ calendarShowBusy: v })} label="Show my calendar’s events" hint="Read-only grey blocks, so you can plan around meetings. Never saved in Hacer’s files." />
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="What to export" className={`${input} w-auto`} value={scope} onChange={(e) => setScope(e.target.value as 'events' | 'dated')}>
          <option value="dated">Everything with a date</option>
          <option value="events">Events only</option>
        </select>
        <button type="button" data-testid="export-ics" className={btn} onClick={async () => void exportIcs(tasksFromFiles(await localDb.files.all()), scope)}>
          Export .ics
        </button>
      </div>
      <p className={note}>An .ics file opens in any calendar: Google Calendar (Settings → Import), Samsung Calendar, Outlook, Apple Calendar.</p>

      {!connected ? (
        <p className={note}>Connect Dropbox or Google Drive (below) to get a live calendar feed that updates on its own.</p>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="calendar-feed">
          <Toggle
            on={feed.enabled}
            label="Live calendar feed"
            onChange={(v) => {
              if (v) setFeed({ enabled: true });
              else void stopCalendarFeed(rt);
            }}
          />
          <p className={note}>
            Keeps a calendar.ics file in your {rt.cloud.name} folder with an unlisted link: anyone who has the link can read your dated tasks, so keep it to yourself. Subscribe once and your calendar stays in sync; calendar apps refresh feeds every few hours.
          </p>
          {feed.enabled && (
            <>
              <select aria-label="What the feed includes" className={`${input} w-auto self-start`} value={feed.scope} onChange={(e) => setFeed({ scope: e.target.value as 'events' | 'dated' })}>
                <option value="events">Events only</option>
                <option value="dated">Everything with a date</option>
              </select>
              {encrypted && (
                <>
                  <p className="text-[14px] text-pen-red">Your sync is encrypted, but a calendar feed has to be readable by your calendar app, so it is plain text.</p>
                  <Toggle on={feed.allowWhenEncrypted} onChange={(v) => setFeed({ allowWhenEncrypted: v })} label="Publish the feed anyway" />
                </>
              )}
              {feedBlocked() ? null : feed.url ? (
                <>
                  <div className="flex gap-2">
                    <input readOnly aria-label="Feed link" className={input} value={feed.url} onFocus={(e) => e.target.select()} />
                    <button
                      type="button"
                      aria-label="Copy link"
                      className="grid size-12 shrink-0 place-items-center rounded-lg border border-rule hover:bg-paper-2"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(feed.url!);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2000);
                        } catch {
                          /* select the field instead */
                        }
                      }}
                    >
                      <Copy {...ICON} size={18} />
                    </button>
                  </div>
                  {copied && <p className={note}>Copied.</p>}
                  <ol className={`${note} list-decimal pl-5`}>
                    <li>Google Calendar on a computer: Settings → Add calendar → From URL → paste the link.</li>
                    <li>Samsung Calendar: it shows Google calendars, so make sure your Google account is added under Calendars.</li>
                    <li>To stop sharing, turn the feed off: the file and its link are deleted.</li>
                  </ol>
                </>
              ) : (
                <p className={note}>Creating the feed… (needs a moment after changes)</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Your own Google OAuth client, for builds that ship without one (Drive sync and Calendar). */
function GoogleClientForm({ onSaved }: { onSaved: () => void }) {
  const [apps, setApps] = useState(cloudApps());
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3"
      data-testid="google-client"
      onSubmit={(e) => {
        e.preventDefault();
        setCloudApps(apps);
        onSaved();
      }}
    >
      <p className={note}>
        In Google Cloud Console: create a project, enable the Google Calendar API (and Drive API for sync), then Credentials → Create OAuth client ID →{' '}
        {platform === 'tauri' ? '“Desktop app”. Paste its client ID and secret (desktop secrets aren’t confidential).' : `“Web application”, with ${location.origin} as an authorised JavaScript origin.`}
      </p>
      {platform === 'tauri' ? (
        <>
          <input className={input} aria-label="Google client ID" placeholder="…apps.googleusercontent.com" spellCheck={false} value={apps.googleDesktop ?? ''} onChange={(e) => setApps({ ...apps, googleDesktop: e.target.value.trim() })} />
          <input className={input} aria-label="Google client secret" placeholder="Client secret" spellCheck={false} value={apps.googleDesktopSecret ?? ''} onChange={(e) => setApps({ ...apps, googleDesktopSecret: e.target.value.trim() })} />
        </>
      ) : (
        <input className={input} aria-label="Google client ID" placeholder="…apps.googleusercontent.com" spellCheck={false} value={apps.googleWeb ?? ''} onChange={(e) => setApps({ ...apps, googleWeb: e.target.value.trim() })} />
      )}
      <button type="submit" className={`${btn} self-start`} disabled={platform === 'tauri' ? !apps.googleDesktop || !apps.googleDesktopSecret : !apps.googleWeb}>
        Save
      </button>
    </form>
  );
}

function CalendarPicker() {
  const s = useSettings();
  const [list, setList] = useState<{ provider: 'android' | 'google' | 'link' | 'ics'; calendarId: string; name: string }[] | null>(null);
  const [err, setErr] = useState('');
  const [ownClient, setOwnClient] = useState(false);
  const [, bump] = useState(0);
  const load = async () => {
    setErr('');
    try {
      if (platform !== 'capacitor' && !(await googleAuth.connected())) await googleAuth.signIn('calendar');
      setList(await listCalendars());
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    }
  };
  const target = s.calendarTarget;
  if (platform === 'capacitor')
    return (
      <div className="flex flex-col gap-2" data-testid="calendar-target">
        <p className={note}>
          Which calendar: <b className="text-ink">{target ? target.name : 'not chosen (opens your calendar app)'}</b>
        </p>
        {list ? (
          <select className={input} aria-label="Calendar" value={target?.calendarId ?? ''} onChange={(e) => void settings.update({ calendarTarget: list.find((x) => x.calendarId === e.target.value) ?? null })}>
            <option value="">Pick a calendar…</option>
            {list.map((c) => (
              <option key={c.calendarId} value={c.calendarId}>
                {c.name}
              </option>
            ))}
          </select>
        ) : (
          <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => void load()}>
            Choose a calendar on this phone
          </button>
        )}
        {err && <p className="text-[14px] text-pen-red">{err}</p>}
      </div>
    );

  // Windows and web: three ways, none of which needs anything set up except the first.
  const mode = target?.provider === 'google' ? 'google' : target?.provider === 'ics' ? 'ics' : 'link';
  const choice = (v: 'google' | 'ics' | 'link', label: string, hint: string) => (
    <button
      key={v}
      type="button"
      role="radio"
      aria-checked={mode === v}
      className={`flex flex-col items-start rounded-lg border p-3 text-left ${mode === v ? 'border-ink bg-card' : 'border-rule'}`}
      onClick={() => {
        if (v === 'link') void settings.update({ calendarTarget: null });
        if (v === 'ics') void settings.update({ calendarTarget: ICS_TARGET });
        if (v === 'google') {
          if (googleConfigured()) void load();
          else setOwnClient(true);
        }
      }}
    >
      <span className="text-[15px] font-medium">{label}</span>
      <span className={note}>{hint}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-2" data-testid="calendar-target">
      <p className={note}>Where events go:</p>
      <div className="flex flex-col gap-1" role="radiogroup" aria-label="Where events go">
        {choice('link', 'Google Calendar, prefilled', 'Opens a ready-made event in your browser; you press Save. Nothing to set up.')}
        {choice('ics', platform === 'tauri' ? 'Outlook / Windows Calendar' : 'Calendar app (.ics file)', 'Opens the event in this computer’s calendar app. Nothing to set up.')}
        {choice('google', target?.provider === 'google' ? target.name.replace(/^Google: /, 'Google Calendar: ') : 'Google Calendar, automatically', 'Adds, moves and deletes events for you. Needs a one-time Google sign-in.')}
      </div>
      {list && (
        <select className={input} aria-label="Calendar" value={target?.provider === 'google' ? target.calendarId : ''} onChange={(e) => void settings.update({ calendarTarget: list.find((x) => x.calendarId === e.target.value) ?? null })}>
          <option value="">Pick a Google calendar…</option>
          {list.map((c) => (
            <option key={c.calendarId} value={c.calendarId}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      {ownClient && !googleConfigured() && (
        <>
          <p className={note}>This build has no Google sign-in of its own. Add your own free Google client once, and Hacer can write events straight into your calendar:</p>
          <GoogleClientForm
            onSaved={() => {
              setOwnClient(false);
              bump((n) => n + 1);
              void load();
            }}
          />
        </>
      )}
      {googleConfigured() && !ownClient && (
        <button type="button" className="self-start text-[13px] text-pencil underline" onClick={() => setOwnClient(true)}>
          Use a different Google client
        </button>
      )}
      {ownClient && googleConfigured() && (
        <GoogleClientForm
          onSaved={() => {
            setOwnClient(false);
            bump((n) => n + 1);
          }}
        />
      )}
      {err && <p className="text-[14px] text-pen-red">{err}</p>}
    </div>
  );
}
