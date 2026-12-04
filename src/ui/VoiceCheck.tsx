// Windows app: "Test the microphone" — records 4 seconds and says exactly what went wrong, if anything.
import { useState } from 'react';
import { btn, note } from './kit';
import { settings } from '../app/settings';

interface Check {
  device: string;
  rate: number;
  channels: number;
  format: string;
  seconds: number;
  peak: number;
  model: boolean;
  model_detail?: string;
  text: string | null;
  error: string | null;
}

function verdict(c: Check, handy: boolean): { ok: boolean; message: string } {
  if (c.error) return { ok: false, message: `The microphone couldn’t be opened: ${c.error}. Check Windows Settings → System → Sound → Input, and that no other app has it to itself.` };
  if (c.seconds < 1) return { ok: false, message: 'Almost no audio arrived. Another app may be holding the microphone.' };
  if (c.peak < 0.002)
    return { ok: false, message: 'Hacer got silence. Windows is probably blocking desktop apps: Settings → Privacy & security → Microphone → turn on “Let desktop apps access your microphone”. Also check the input device and its volume in Settings → System → Sound.' };
  if (!c.model && handy) return { ok: true, message: 'The microphone works. Speech goes through Handy, so the built-in model isn’t needed. Try the mic button on a new task.' };
  if (!c.model)
    return {
      ok: false,
      message: `The microphone works, but the offline speech model didn’t load. ${c.model_detail ? `(${c.model_detail}) ` : ''}Install the newest Windows build over this one; or use your own speech-to-text key in Settings → Sorting & AI.`,
    };
  if (!c.text) return { ok: c.peak > 0.02, message: c.peak < 0.02 ? 'Sound came through but very quietly, and no words were recognised. Raise the input volume or speak closer.' : 'Sound came through, but no English words were recognised. The offline model is English (US); speak clearly, or add a speech-to-text key for other languages and accents.' };
  return { ok: true, message: 'Working. That’s what the offline model heard.' };
}

export function VoiceCheck() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Check | null>(null);
  const [handy, setHandy] = useState(false);
  const run = async () => {
    setBusy(true);
    setRes(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const s = settings.get();
      setHandy(s.winSpeech !== 'builtin' && !!(await invoke<string | null>('handy_find', { custom: s.handyPath || null }).catch(() => null)));
      setRes(await invoke<Check>('voice_check', { seconds: 4 }));
    } catch (e) {
      setRes({ device: '', rate: 0, channels: 0, format: '', seconds: 0, peak: 0, model: false, model_detail: '', text: null, error: String(e) });
    } finally {
      setBusy(false);
    }
  };
  const v = res ? verdict(res, handy) : null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="voice-check">
      <p className="text-[15px] font-medium text-ink">Test the microphone</p>
      <p className={note}>Press, then say a short sentence like “call Ana tomorrow at 3”.</p>
      <button type="button" className={`${btn} self-start`} disabled={busy} onClick={() => void run()}>
        {busy ? 'Listening for 4 seconds…' : 'Test'}
      </button>
      {res && v && (
        <div className="flex flex-col gap-1 text-[14px]">
          <p className={v.ok ? 'text-ink' : 'text-pen-red'}>{v.ok ? '✓ ' : '✗ '}{v.message}</p>
          {res.text && <p className="rounded bg-paper-2 px-2 py-1 text-ink">“{res.text}”</p>}
          <p className="text-[12px] text-pencil">
            {res.device || 'No device'} · {res.rate} Hz · {res.channels} ch · {res.format} · level {Math.round(res.peak * 100)}% · {res.seconds.toFixed(1)} s · offline model {res.model ? 'found' : 'missing'}
          </p>
        </div>
      )}
    </div>
  );
}
