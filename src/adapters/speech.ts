// Speech engines per platform.
//   Web + Windows (spec §5): Web Speech API first. In the Windows app it is tried and, if WebView2
//   can't provide it, recording falls back to the Rust recorder + your speech-to-text provider.
//   Android: on-device recogniser (@capacitor-community/speech-recognition).
import { sttAvailable, transcribe } from '../ai/llm';
import { settings } from '../app/settings';
import { isOnline, platform, type Platform } from './platform';

export class VoiceOfflineError extends Error {
  constructor() {
    super('Voice needs internet here');
  }
}
export class VoiceNoEngineError extends Error {
  constructor() {
    super(
      platform === 'tauri'
        ? 'Voice typing isn’t built into the Windows app. Add a Groq or OpenAI key in Settings → Sorting & AI to turn speech into text.'
        : 'This browser has no voice typing. Add a Groq or OpenAI key in Settings → Sorting & AI, or use Chrome or Edge.',
    );
  }
}

// Some engines expose the Web Speech API but can't reach a speech service: the Windows app's WebView2,
// Brave, Opera, Electron-style shells. They fail with "network" even when you're online. Once seen,
// skip the engine on this device and use the next one (recorder + your speech-to-text provider).
const BROKEN_KEY = 'hacer.webSpeechBroken';
const webSpeechBroken = () => {
  try {
    return localStorage.getItem(BROKEN_KEY) === '1';
  } catch {
    return false;
  }
};
const markBroken = () => {
  try {
    localStorage.setItem(BROKEN_KEY, '1');
  } catch {
    /* ignore */
  }
};
export class VoicePermissionError extends Error {
  constructor() {
    super('Microphone permission is off');
  }
}

export interface SpeechSession {
  stop(): Promise<string>;
  cancel(): void;
  /** Resolves when the engine stops by itself (silence). */
  ended?: Promise<void>;
}

export interface SpeechEngine {
  readonly name: string;
  start(onInterim?: (text: string) => void): Promise<SpeechSession>;
}

// ---------- Web Speech API ----------

type SRResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
export type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<SRResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export function speechRecognitionCtor(): (new () => SR) | null {
  const w = globalThis as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const webSpeechEngine: SpeechEngine = {
  name: 'web-speech',
  start(onInterim) {
    const Ctor = speechRecognitionCtor();
    if (!Ctor || webSpeechBroken() || platform === 'tauri') return Promise.reject(new Error('SpeechRecognition unavailable'));
    if (!isOnline()) return Promise.reject(new VoiceOfflineError());
    const rec = new Ctor();
    rec.lang = navigator.language || 'en-GB';
    rec.continuous = true;
    rec.interimResults = true;
    let finalText = '';
    let interim = '';
    let failure: string | null = null;
    let endResolve: () => void = () => {};
    const ended = new Promise<void>((r) => (endResolve = r));
    rec.onresult = (e) => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim?.((finalText + interim).trim());
    };
    rec.onerror = (e) => void (failure = e.error);
    rec.onend = () => endResolve();
    // Resolve only once the engine has really started (or fail fast), so callers can fall back.
    return new Promise<SpeechSession>((resolve, reject) => {
      const session: SpeechSession = {
        ended,
        async stop() {
          rec.stop();
          await ended;
          if (failure === 'not-allowed' || failure === 'service-not-allowed') throw new VoicePermissionError();
          if (failure === 'network') {
            if (isOnline()) {
              markBroken(); // online but the engine can't reach its service: never use it here again
              throw new VoiceNoEngineError();
            }
            throw new VoiceOfflineError();
          }
          return (finalText + interim).trim();
        },
        cancel: () => rec.abort(),
      };
      let settled = false;
      rec.onstart = () => {
        settled = true;
        resolve(session);
      };
      ended.then(() => {
        if (failure === 'network' && isOnline()) markBroken();
        if (!settled) reject(failure === 'not-allowed' ? new VoicePermissionError() : new Error(`SpeechRecognition ${failure ?? 'ended'}`));
      });
      try {
        rec.start();
      } catch (e) {
        reject(e);
      }
      // A broken engine reports "network" straight after starting; give it a moment so we can fall back.
      rec.onerror = (e) => {
        failure = e.error;
        if (!settled && e.error === 'network') {
          settled = true;
          if (isOnline()) markBroken();
          rec.abort();
          reject(new Error('web speech unreachable'));
        }
      };
      // Engines that never fire onstart: assume started after a moment.
      setTimeout(() => {
        if (!settled && !failure) {
          settled = true;
          resolve(session);
        }
      }, 400);
    });
  },
};

// ---------- MediaRecorder → speech-to-text provider ----------

function pickMime(): { mime: string; ext: string } {
  const c = [
    { mime: 'audio/webm;codecs=opus', ext: 'webm' },
    { mime: 'audio/webm', ext: 'webm' },
    { mime: 'audio/mp4', ext: 'm4a' },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
  ];
  return c.find((x) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(x.mime)) ?? { mime: '', ext: 'webm' };
}

export const recorderEngine: SpeechEngine = {
  name: 'recorder',
  async start() {
    if (settings.get().strictPrivacy) throw new Error('Strict privacy is on: only on-device voice is used.');
    if (!sttAvailable(settings.get().ai)) throw new VoiceNoEngineError();
    if (!isOnline()) throw new VoiceOfflineError();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new VoicePermissionError();
    }
    const { mime, ext } = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start();
    const release = () => stream.getTracks().forEach((t) => t.stop());
    return {
      async stop() {
        rec.stop();
        await stopped;
        release();
        const blob = new Blob(chunks, { type: mime || 'audio/webm' });
        if (blob.size < 1000) return '';
        return transcribe(blob, `voice.${ext}`, settings.get().ai); // audio is not kept
      },
      cancel() {
        rec.onstop = null;
        if (rec.state !== 'inactive') rec.stop();
        release();
      },
    };
  },
};

// ---------- Windows app: Rust recorder + offline Vosk (no key, no internet) ----------
// WebView2 has no working voice typing, and its microphone prompt is unreliable, so the Windows app
// records in Rust. The speech model ships with the app; if a build lacks it, your speech-to-text key is used.

export const windowsEngine: SpeechEngine = {
  name: 'windows',
  async start() {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('native_record_start');
    return {
      async stop() {
        try {
          return await invoke<string>('native_record_stop_text');
        } catch (e) {
          if (String(e) !== 'no-local') throw new Error(String(e));
          if (settings.get().strictPrivacy || !sttAvailable(settings.get().ai)) throw new VoiceNoEngineError();
          if (!isOnline()) throw new VoiceOfflineError();
          const wav = await invoke<ArrayBuffer>('native_record_take_wav');
          return transcribe(new Blob([wav], { type: 'audio/wav' }), 'voice.wav', settings.get().ai);
        }
      },
      cancel() {
        void invoke('native_record_cancel');
      },
    };
  },
};

// ---------- Windows app + Handy (handy.computer) ----------
// Hacer starts and stops Handy's recording; Handy (Parakeet or Whisper, offline) pastes the text into
// Hacer, and the paste is caught here instead of landing in whatever field has focus.

export class HandyMissingError extends Error {
  constructor() {
    super('Handy wasn’t found. Set where handy.exe is in Settings → Voice, or switch the engine to Built-in.');
  }
}

function waitForPaste(ms: number): { promise: Promise<string>; stop: () => void } {
  let stop = () => {};
  const promise = new Promise<string>((resolve, reject) => {
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text') ?? '';
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
      resolve(text.trim());
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error('Handy didn’t send any text back. In Handy’s settings keep “Paste method” on Ctrl+V, and keep Hacer in front while it transcribes.'));
    }, ms);
    stop = () => {
      window.removeEventListener('paste', onPaste, true);
      clearTimeout(timer);
    };
    window.addEventListener('paste', onPaste, true);
  });
  return { promise, stop };
}

export const handyEngine: SpeechEngine = {
  name: 'handy',
  async start() {
    const { invoke } = await import('@tauri-apps/api/core');
    const custom = settings.get().handyPath || null;
    try {
      await invoke('handy_toggle', { custom });
    } catch (e) {
      throw String(e) === 'handy-missing' ? new HandyMissingError() : new Error(String(e));
    }
    return {
      async stop() {
        const paste = waitForPaste(30_000);
        try {
          await invoke('handy_toggle', { custom });
        } catch (e) {
          paste.stop();
          throw new Error(String(e));
        }
        return paste.promise;
      },
      cancel() {
        void invoke('handy_cancel', { custom });
      },
    };
  },
};

// ---------- Android on-device recogniser ----------

export const androidEngine: SpeechEngine = {
  name: 'android',
  async start(onInterim) {
    const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
    const { available } = await SpeechRecognition.available();
    if (!available) throw new Error('recogniser unavailable');
    const perm = await SpeechRecognition.checkPermissions();
    if (perm.speechRecognition !== 'granted') {
      const req = await SpeechRecognition.requestPermissions();
      if (req.speechRecognition !== 'granted') throw new VoicePermissionError();
    }
    let latest = '';
    let endResolve: () => void = () => {};
    const ended = new Promise<void>((r) => (endResolve = r));
    const partial = await SpeechRecognition.addListener('partialResults', (d: { matches?: string[] }) => {
      latest = d.matches?.[0] ?? latest;
      onInterim?.(latest);
    });
    const state = await SpeechRecognition.addListener('listeningState', (d: { status: 'started' | 'stopped' }) => {
      if (d.status === 'stopped') endResolve();
    });
    const cleanup = () => {
      void partial.remove();
      void state.remove();
    };
    SpeechRecognition.start({ language: navigator.language || 'en-GB', partialResults: true, popup: false, maxResults: 1 }).catch(() => endResolve());
    return {
      ended,
      async stop() {
        await SpeechRecognition.stop().catch(() => {});
        await Promise.race([ended, new Promise((r) => setTimeout(r, 1200))]);
        cleanup();
        return latest.trim();
      },
      cancel() {
        SpeechRecognition.stop().catch(() => {});
        cleanup();
      },
    };
  },
};

/** Try engines in order; the first that starts wins. */
function firstThatStarts(engines: SpeechEngine[]): SpeechEngine {
  return {
    name: engines.map((e) => e.name).join('>'),
    async start(onInterim) {
      let last: unknown = null;
      for (const e of engines) {
        try {
          return await e.start(onInterim);
        } catch (err) {
          if (err instanceof VoicePermissionError) throw err;
          last = err;
        }
      }
      throw last ?? new VoiceNoEngineError();
    },
  };
}

export function chooseEngine(p: Platform = platform): SpeechEngine {
  if (p === 'capacitor') return firstThatStarts([androidEngine, recorderEngine]);
  if (p === 'tauri') {
    // Picked on each press, so changing the engine in Settings applies straight away.
    const pick = () => {
      const mode = settings.get().winSpeech;
      if (mode === 'handy') return firstThatStarts([handyEngine]);
      if (mode === 'builtin') return firstThatStarts([windowsEngine, recorderEngine]);
      return firstThatStarts([handyEngine, windowsEngine, recorderEngine]);
    };
    return { name: 'windows', start: (onInterim) => pick().start(onInterim) };
  }
  return firstThatStarts([webSpeechEngine, recorderEngine]);
}

/** Lets Settings offer "try the browser's voice typing again". */
export function resetWebSpeech(): void {
  try {
    localStorage.removeItem(BROKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function voiceErrorMessage(e: unknown): string {
  if (e instanceof VoiceOfflineError || e instanceof VoiceNoEngineError || e instanceof VoicePermissionError || e instanceof HandyMissingError) return e.message;
  const msg = e instanceof Error ? e.message : String(e ?? '');
  if (/no microphone|no input device/i.test(msg)) return 'No microphone found. Check Windows Settings → Sound → Input.';
  if (/access|denied|permission/i.test(msg)) return 'Hacer can’t use the microphone. Allow it in Windows Settings → Privacy → Microphone.';
  return `Voice didn't work${msg ? ` (${msg.slice(0, 80)})` : ''}. Try again or type it.`;
}
