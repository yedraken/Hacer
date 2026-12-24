// S32 Private scratchpad: quick thought capture, locked list, password + biometric unlock.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { passwordProblem, privateNoteTitle } from '../core';
import { biometricAvailable, privateNotes, type NotesState } from '../app/privateNotes';
import { platform } from '../adapters/platform';
import { showSnackbar } from '../app/events';
import { ICON, Fingerprint, Lock, Plus, Search, Trash2, X } from './icons';
import { Sheet, Toggle, btn, ghost, input, note } from './kit';
import { pushBack } from './backStack';

export function usePrivateNotes(): NotesState {
  return useSyncExternalStore(
    (cb) => privateNotes.subscribe(cb),
    () => privateNotes.state(),
  );
}

function useBiometricAvailable() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (platform !== 'web') void biometricAvailable().then(setOk);
  }, []);
  return ok;
}

/** First use: choose the master password. There is no recovery, and the screen says so. */
function Setup({ onDone }: { onDone: () => void }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [bio, setBio] = useState(true);
  const [busy, setBusy] = useState(false);
  const canBio = useBiometricAvailable();
  const problem = p1 ? passwordProblem(p1) : null;
  const ok = !problem && p1.length > 0 && p1 === p2;
  return (
    <form
      className="mx-auto flex max-w-md flex-col gap-3"
      data-testid="notes-setup"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok) return;
        setBusy(true);
        await privateNotes.setup(p1, canBio && bio);
        setBusy(false);
        onDone();
      }}
    >
      <p className="flex items-center gap-2 text-[17px] font-semibold text-ink">
        <Lock {...ICON} /> Set up private notes
      </p>
      <p className={note}>Notes are encrypted on this device before they sync. Dropbox or Google Drive only ever stores scrambled text.</p>
      <input className={input} type="password" autoComplete="new-password" placeholder="Master password" aria-label="Master password" value={p1} onChange={(e) => setP1(e.target.value)} autoFocus />
      <input className={input} type="password" autoComplete="new-password" placeholder="Type it again" aria-label="Repeat password" value={p2} onChange={(e) => setP2(e.target.value)} />
      {problem && <p className="text-[14px] text-pen-red">{problem}</p>}
      {p2 && p1 !== p2 && <p className="text-[14px] text-pen-red">The passwords don’t match.</p>}
      {canBio && <Toggle on={bio} onChange={setBio} label={platform === 'tauri' ? 'Unlock with Windows Hello' : 'Unlock with fingerprint or face'} hint="The key is kept in this device’s secure store." />}
      <p className="rounded-lg border border-pen-red/40 bg-pen-red/5 p-3 text-[14px] text-ink">If you forget this password, your private notes can’t be recovered. Not by you, and not by anyone else.</p>
      <button type="submit" className={btn} disabled={!ok || busy}>
        {busy ? 'Setting up…' : 'Create'}
      </button>
    </form>
  );
}

/** Full-screen, distraction-free editor. Saves encrypted on close (and every few seconds). */
export function QuickNote({ path: initialPath, onClose, onAll }: { path?: string | null; onClose: () => void; onAll?: () => void }) {
  const st = usePrivateNotes();
  const existing = st.status === 'unlocked' && initialPath ? st.notes.find((n) => n.path === initialPath) : undefined;
  const [body, setBody] = useState(existing?.body ?? '');
  const path = useRef<string | null>(initialPath ?? null);
  const created = useRef(existing?.created ?? Date.now());
  const saved = useRef(existing?.body ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);

  const save = async () => {
    if (body === saved.current) return;
    saved.current = body;
    path.current = await privateNotes.save(path.current, body, created.current);
  };
  const close = async () => {
    await save();
    if (body.trim() && !initialPath) showSnackbar({ key: 'qnote', message: 'Private note saved (encrypted)' });
    onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => pushBack(() => void closeRef.current()), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && (e.preventDefault(), void closeRef.current()); // preventDefault: a sheet underneath stays
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void save(), 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body]);
  useEffect(() => {
    if (st.status !== 'none') ref.current?.focus();
  }, [st.status]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper" role="dialog" aria-modal="true" aria-label="Private note" data-testid="quick-note">
      <header className="flex min-h-14 items-center gap-1 px-2" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <span className="flex flex-1 items-center gap-1.5 pl-2 text-[13px] text-pencil">
          <Lock {...ICON} size={14} /> Private · encrypted
        </span>
        {onAll && st.status !== 'none' && (
          <button type="button" className={ghost} onClick={() => void save().then(onAll)}>
            All notes
          </button>
        )}
        {initialPath && (
          <button
            type="button"
            aria-label="Delete note"
            className="grid size-12 place-items-center rounded-full text-pencil hover:bg-paper-2"
            onClick={async () => {
              if (!confirm('Delete this note? It can’t be brought back.')) return;
              await privateNotes.remove(initialPath);
              onClose();
            }}
          >
            <Trash2 {...ICON} />
          </button>
        )}
        <button type="button" aria-label="Done" data-testid="quick-note-close" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => void close()}>
          <X {...ICON} />
        </button>
      </header>
      {st.status === 'none' ? (
        <div className="flex-1 overflow-y-auto px-4 pb-10">
          <Setup onDone={() => ref.current?.focus()} />
        </div>
      ) : (
        <textarea
          ref={ref}
          aria-label="Note"
          data-testid="quick-note-text"
          className="mx-auto w-full max-w-3xl flex-1 resize-none bg-transparent px-5 pb-10 text-[18px] leading-relaxed text-ink placeholder:text-pencil focus:outline-none"
          placeholder="What’s on your mind? Nothing here becomes a task."
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            privateNotes.touch();
          }}
        />
      )}
    </div>
  );
}

function Unlock() {
  const st = usePrivateNotes();
  const [pw, setPw] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const bio = st.status === 'locked' && st.biometric;
  useEffect(() => {
    if (bio) void privateNotes.unlockBiometric();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <form
      className="mx-auto flex max-w-sm flex-col items-stretch gap-3 pt-8"
      data-testid="notes-unlock"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const ok = await privateNotes.unlock(pw);
        setBusy(false);
        setBad(!ok);
        if (ok) setPw('');
      }}
    >
      <span className="mx-auto grid size-14 place-items-center rounded-full bg-paper-2 text-ink">
        <Lock {...ICON} size={26} />
      </span>
      <p className="text-center text-[15px] text-ink-soft">Private notes are locked.</p>
      <input className={input} type="password" autoComplete="current-password" placeholder="Master password" aria-label="Master password" value={pw} onChange={(e) => (setPw(e.target.value), setBad(false))} autoFocus={!bio} />
      {bad && <p className="text-[14px] text-pen-red">That password didn’t work.</p>}
      <button type="submit" className={btn} disabled={!pw || busy}>
        {busy ? 'Unlocking…' : 'Unlock'}
      </button>
      {bio && (
        <button type="button" className={`${ghost} flex items-center justify-center gap-2`} onClick={() => void privateNotes.unlockBiometric()}>
          <Fingerprint {...ICON} /> {platform === 'tauri' ? 'Use Windows Hello' : 'Use fingerprint'}
        </button>
      )}
    </form>
  );
}

function VaultSettings() {
  const st = usePrivateNotes();
  const canBio = useBiometricAvailable();
  const [pw, setPw] = useState('');
  const [open, setOpen] = useState(false);
  if (st.status !== 'unlocked') return null;
  const problem = pw ? passwordProblem(pw) : null;
  return (
    <div className="mt-6 flex flex-col gap-3 border-t border-rule pt-4">
      {canBio && (
        <Toggle
          on={st.biometric}
          onChange={async (v) => {
            if (!(await privateNotes.setBiometric(v))) showSnackbar({ key: 'bio', message: 'Couldn’t confirm it was you' });
          }}
          label={platform === 'tauri' ? 'Unlock with Windows Hello' : 'Unlock with fingerprint or face'}
        />
      )}
      {open ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (problem || !pw) return;
            await privateNotes.changePassword(pw);
            setPw('');
            setOpen(false);
            showSnackbar({ key: 'pw', message: 'Password changed on all your devices' });
          }}
        >
          <input className={input} type="password" autoComplete="new-password" placeholder="New master password" aria-label="New master password" value={pw} onChange={(e) => setPw(e.target.value)} />
          {problem && <p className="text-[14px] text-pen-red">{problem}</p>}
          <button type="submit" className={btn} disabled={!pw || !!problem}>
            Change password
          </button>
        </form>
      ) : (
        <button type="button" className={`${ghost} self-start`} onClick={() => setOpen(true)}>
          Change password
        </button>
      )}
      <p className={note}>Notes lock after 5 minutes without use, or a minute after you leave the app.</p>
    </div>
  );
}

export function PrivateNotesPage({ onClose, onOpen }: { onClose: () => void; onOpen: (path: string | null) => void }) {
  const st = usePrivateNotes();
  const [q, setQ] = useState('');
  const list = st.status === 'unlocked' ? st.notes.filter((n) => !q.trim() || n.body.toLowerCase().includes(q.trim().toLowerCase())) : [];
  return (
    <Sheet
      title="Private notes"
      onClose={onClose}
      testId="private-notes"
      actions={
        st.status === 'unlocked' ? (
          <button type="button" aria-label="Lock" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={() => privateNotes.lock()}>
            <Lock {...ICON} />
          </button>
        ) : null
      }
    >
      {st.status === 'none' ? (
        <Setup onDone={() => {}} />
      ) : st.status === 'locked' ? (
        <Unlock />
      ) : (
        <div className="flex flex-col gap-2" onPointerDown={() => privateNotes.touch()} onKeyDown={() => privateNotes.touch()}>
          <div className="flex gap-2">
            <label className="relative flex-1">
              <Search {...ICON} size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-pencil" />
              <input className={`${input} pl-9`} placeholder="Search notes" aria-label="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <button type="button" className={`${btn} flex items-center gap-1`} onClick={() => onOpen(null)}>
              <Plus {...ICON} size={18} /> New
            </button>
          </div>
          {st.unreadable > 0 && <p className="text-[14px] text-pen-red">{st.unreadable} note{st.unreadable === 1 ? '' : 's'} couldn’t be opened with this key.</p>}
          {!list.length && <p className={`${note} py-8 text-center`}>{q ? 'No notes match.' : 'No private notes yet.'}</p>}
          <ul className="flex flex-col">
            {list.map((n) => (
              <li key={n.path}>
                <button type="button" className="flex w-full flex-col items-start gap-0.5 rounded-lg border-b border-rule px-2 py-3 text-left hover:bg-paper-2" onClick={() => onOpen(n.path)}>
                  <span className="w-full truncate text-[16px] font-medium text-ink">{privateNoteTitle(n.body)}</span>
                  <span className="w-full truncate text-[13px] text-pencil">
                    {new Date(n.updated).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · {n.body.split('\n').filter((l) => l.trim()).slice(1).join(' ').slice(0, 90)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <VaultSettings />
        </div>
      )}
    </Sheet>
  );
}
