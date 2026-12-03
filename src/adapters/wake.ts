// Catchphrase ("wake phrase") capture: say "hey notebook, create a budget due tomorrow hashtag finance".
//
//   Windows + Android: an on-device keyword spotter (Vosk) listens in the background, including
//     when the app is hidden. Audio never leaves the device for the listening part.
//   Web: the Web Speech API listens while the tab is open. In Chrome/Edge that streams audio to the
//     browser vendor's speech service the whole time, so Settings says so before you turn it on.
import { afterWakePhrase } from '../core';
import { platform } from './platform';
import { speechRecognitionCtor } from './speech';

export interface WakeHandlers {
  /** Full utterance after the phrase (may be '' if nothing followed it yet). */
  onCapture: (text: string) => void;
  onListening?: (on: boolean) => void;
  onError?: (message: string) => void;
}

export interface WakeController {
  stop(): Promise<void>;
}

const SILENCE_MS = 1_800;
const MAX_UTTERANCE_MS = 30_000;

/** Web: continuous recognition; after the phrase, collect speech until 1.8 s of silence. */
function startWeb(phrase: string, h: WakeHandlers): WakeController {
  const Ctor = speechRecognitionCtor();
  if (!Ctor) {
    h.onError?.('This browser has no speech recognition. Try Chrome or Edge, or the desktop/Android app.');
    return { stop: async () => {} };
  }
  let stopped = false;
  let rec: InstanceType<typeof Ctor> | null = null;
  let armedAt = 0;
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;
  let captured = '';

  const finish = () => {
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = null;
    const text = captured.trim();
    captured = '';
    armedAt = 0;
    h.onListening?.(false);
    if (text) h.onCapture(text);
    rec?.abort(); // restart clean so old results don't re-trigger
  };

  const run = () => {
    if (stopped) return;
    rec = new Ctor();
    rec.lang = navigator.language || 'en-GB';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let all = '';
      for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript + ' ';
      const after = afterWakePhrase(all, phrase);
      if (after === null) return;
      if (!armedAt) {
        armedAt = Date.now();
        h.onListening?.(true);
      }
      captured = after;
      if (silenceTimer) clearTimeout(silenceTimer);
      // Just the phrase so far: give the speaker a few seconds to start.
      const wait = Date.now() - armedAt > MAX_UTTERANCE_MS ? 0 : after ? SILENCE_MS : 4_000;
      silenceTimer = setTimeout(finish, wait);
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        stopped = true;
        h.onError?.('Microphone permission is off');
      }
    };
    rec.onend = () => {
      if (armedAt && captured) finish();
      if (!stopped) setTimeout(run, 300); // browsers end sessions periodically: restart
    };
    try {
      rec.start();
    } catch {
      setTimeout(run, 1000);
    }
  };
  run();
  return {
    stop: async () => {
      stopped = true;
      if (silenceTimer) clearTimeout(silenceTimer);
      rec?.abort();
    },
  };
}

/** Windows: Rust (Vosk) listens; transcripts arrive as 'wake-transcript' events. */
async function startTauri(phrase: string, background: boolean, h: WakeHandlers): Promise<WakeController> {
  const [{ invoke }, { listen }] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);
  const offs = await Promise.all([
    listen<{ text: string }>('wake-transcript', ({ payload }) => h.onCapture(payload.text)),
    listen<{ on: boolean }>('wake-listening', ({ payload }) => h.onListening?.(payload.on)),
    listen<{ message: string }>('wake-error', ({ payload }) => h.onError?.(payload.message)),
  ]);
  try {
    await invoke('wake_start', { phrase, background });
  } catch (e) {
    h.onError?.(String(e));
  }
  return {
    stop: async () => {
      offs.forEach((off) => off());
      await invoke('wake_stop').catch(() => {});
    },
  };
}

/** Android: a foreground service (Vosk) listens; captures are queued natively and drained by nativeBridge. */
async function startAndroid(phrase: string, h: WakeHandlers): Promise<WakeController> {
  const { TriageNative } = await import('./nativePlugin');
  try {
    await TriageNative.startWake({ phrase });
  } catch (e) {
    h.onError?.(e instanceof Error ? e.message : String(e));
  }
  return { stop: async () => void (await TriageNative.stopWake().catch(() => {})) };
}

export async function startWakeListener(phrase: string, background: boolean, h: WakeHandlers): Promise<WakeController> {
  if (platform === 'tauri') return startTauri(phrase, background, h);
  if (platform === 'capacitor') return startAndroid(phrase, h);
  return startWeb(phrase, h);
}
