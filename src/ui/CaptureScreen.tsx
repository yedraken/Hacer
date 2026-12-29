// Android share target and Quick Settings tile / launcher shortcut (spec §5).
import { useEffect, useRef, useState } from 'react';
import { systemNotify } from '../adapters/notify';
import { chooseEngine, voiceErrorMessage, type SpeechSession } from '../adapters/speech';
import { captureAndConfirm, finishAndroidCapture, type CaptureRequest } from '../app/nativeBridge';
import type { Runtime } from '../app/runtime';
import { isEmptyTranscript } from '../core';
import { pushBack } from './backStack';
import { MicButton } from './MicButton';
import { assistant } from '../app/assistant';
import { privateNotes } from '../app/privateNotes';

const engine = chooseEngine();

export function CaptureScreen({ request, rt, onDone }: { request: CaptureRequest; rt: Runtime; onDone: () => void }) {
  const [phase, setPhase] = useState<'listening' | 'transcribing' | 'saving'>(request.mode === 'voice' || request.mode === 'ramble' ? 'listening' : 'saving');
  const [interim, setInterim] = useState('');
  const session = useRef<SpeechSession | null>(null);
  const finished = useRef(false);
  const [savingText, setSavingText] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const finish = async (text: string | null) => {
    if (finished.current) return;
    finished.current = true;
    if (request.mode === 'text') {
      if (text != null) {
        setSavingText(true);
        setSaveError(false);
        try {
          // Wait for local storage only. AI triage may need a connection.
          const saved = await rt.service.capture(text, 'typed', { snackbar: false });
          if (!saved) throw new Error('Empty task');
          void saved.done.catch(() => systemNotify('Saved. Check the Inbox for pending tasks.'));
        } catch {
          finished.current = false;
          setSavingText(false);
          setSaveError(true);
          return;
        }
        void systemNotify('Task saved', { haptic: true });
      }
      onDone();
      return;
    }
    if (request.mode === 'ramble') {
      // Ramble: with AI, it's sorted into tasks and the review opens in the app. Without AI, it's
      // kept as a private thought (encrypted), so nothing said is lost.
      onDone();
      if (text == null || isEmptyTranscript(text)) return void systemNotify("Didn't catch that");
      if (rt.service.hasAi()) await assistant.addVoice(text, true);
      else if ((await privateNotes.save(null, text)) !== null) await systemNotify('Saved to your private thoughts');
      else window.dispatchEvent(new CustomEvent('quick-note'));
      return;
    }
    if (text != null) {
      if (isEmptyTranscript(text)) await systemNotify("Didn't catch that");
      else await captureAndConfirm(rt, text, request.mode === 'share' ? 'share' : 'voice');
    }
    onDone();
    await finishAndroidCapture();
  };

  const stop = async () => {
    const s = session.current;
    session.current = null;
    if (!s) return;
    setPhase('transcribing');
    try {
      await finish(await s.stop());
    } catch (e) {
      await systemNotify(voiceErrorMessage(e));
      await finish(null);
    }
  };

  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (request.mode === 'text') {
      // Android removes a handler when Back is pressed. Keep it available after a failed save.
      let remove = pushBack(close);
      function close() {
        if (finished.current) remove = pushBack(close);
        else void finish(null);
      }
      return () => remove();
    }
    if (request.mode === 'share') {
      void finish(request.text.slice(0, 4000));
      return;
    }
    let cancelled = false;
    engine
      .start(setInterim)
      .then((s) => {
        if (cancelled || finished.current) return s.cancel();
        session.current = s;
        s.ended?.then(() => void stop()); // stops by itself after a pause
      })
      .catch(async (e) => {
        if (cancelled || finished.current) return;
        await systemNotify(voiceErrorMessage(e));
        await finish(null);
      });
    return () => {
      cancelled = true;
      session.current?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 flex flex-col justify-end bg-black/40">
      <div className="paper rounded-t-3xl p-6 pb-10 text-center">
        {request.mode === 'text' ? (
          <form
            className="flex flex-col gap-3 text-left"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) void finish(typed.trim());
            }}
          >
            <label className="font-hand text-[26px] text-ink" htmlFor="quick-text">
              Quick add
            </label>
            <input id="quick-text" disabled={savingText} autoFocus enterKeyHint="done" className="min-h-12 rounded-xl border-2 border-ink bg-card px-4 text-[16px] text-ink focus:outline-none" placeholder="Create a budget due tomorrow #finance" value={typed} onChange={(e) => setTyped(e.target.value)} />
            {saveError && <p role="alert" className="text-pen-red">Couldn’t save this task. Try again.</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={savingText} className="min-h-12 px-4 text-[15px] text-ink-soft" onClick={() => void finish(null)}>
                Cancel
              </button>
              <button type="submit" disabled={savingText || !typed.trim()} className="min-h-12 rounded-lg bg-ink px-5 text-[15px] font-medium text-paper disabled:opacity-50">
                {savingText ? 'Saving…' : 'Add'}
              </button>
            </div>
          </form>
        ) : request.mode === 'share' ? (
          <p className="font-hand text-[26px] text-ink">Writing it down…</p>
        ) : (
          <div className="flex flex-col items-center gap-4">
            <p className="min-h-8 text-[18px] text-ink">{phase === 'transcribing' ? 'Writing it down…' : interim || (request.mode === 'ramble' ? 'Ramble away. I’ll sort it into tasks.' : 'Listening…')}</p>
            <MicButton state={phase === 'listening' ? 'listening' : 'transcribing'} elapsed={0} size="lg" onPress={() => {}} onRelease={() => void stop()} />
            <button type="button" className="min-h-12 px-4 text-[15px] text-ink-soft" onClick={() => (session.current?.cancel(), void finish(null))}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
