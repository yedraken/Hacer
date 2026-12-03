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
    super('Voice needs a speech-to-text key (Groq or OpenAI) in Settings');
  }
}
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
    if (!Ctor) return Promise.reject(new Error('SpeechRecognition unavailable'));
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
          if (failure === 'network') throw new VoiceOfflineError();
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
        if (!settled) reject(failure === 'not-allowed' ? new VoicePermissionError() : new Error(`SpeechRecognition ${failure ?? 'ended'}`));
      });
      try {
        rec.start();
      } catch (e) {
        reject(e);
      }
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
  return firstThatStarts([webSpeechEngine, recorderEngine]);
}

export function voiceErrorMessage(e: unknown): string {
  if (e instanceof VoiceOfflineError || e instanceof VoiceNoEngineError || e instanceof VoicePermissionError) return e.message;
  return "Voice didn't work. Try again or type it.";
}
