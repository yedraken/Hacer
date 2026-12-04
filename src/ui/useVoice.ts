// Hold-to-talk controller shared by the mic button and Space-to-talk.
import { platform } from '../adapters/platform';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HOLD_MAX_MS, classifyHold, isEmptyTranscript } from '../core';
import { chooseEngine, voiceErrorMessage, type SpeechSession } from '../adapters/speech';
import { showSnackbar } from '../app/events';

export type VoiceState = 'idle' | 'listening' | 'transcribing';

const engine = chooseEngine();

export function useVoice(onTranscript: (text: string) => void) {
  const [state, setState] = useState<VoiceState>('idle');
  const [interim, setInterim] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const pressedAt = useRef(0);
  const session = useRef<Promise<SpeechSession | null> | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const releaseRef = useRef<(slidOff: boolean) => void>(() => {});

  const clearTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const press = useCallback(() => {
    if (session.current) return;
    pressedAt.current = Date.now();
    setInterim('');
    setElapsed(0);
    setState('listening');
    session.current = engine.start(setInterim).catch((e) => {
      showSnackbar({ key: 'voice', message: voiceErrorMessage(e) });
      return null;
    });
    timer.current = setInterval(() => {
      const ms = Date.now() - pressedAt.current;
      setElapsed(ms);
      if (ms >= HOLD_MAX_MS) releaseRef.current(false);
    }, 250);
  }, []);

  const release = useCallback(
    async (slidOff: boolean) => {
      const pending = session.current;
      if (!pending) return;
      session.current = null;
      clearTimer();
      const outcome = classifyHold(Date.now() - pressedAt.current, slidOff);
      const s = await pending;
      if (!s) return setState('idle');
      if (outcome !== 'record') {
        s.cancel();
        setState('idle');
        setInterim('');
        showSnackbar({ key: 'voice', message: outcome === 'tap' ? 'Hold to talk' : 'Cancelled' });
        return;
      }
      setState('transcribing');
      try {
        const text = await s.stop();
        if (isEmptyTranscript(text)) showSnackbar({ key: 'voice', message: platform === 'tauri' ? "Didn't catch that. Settings → Voice → Test the microphone shows why." : "Didn't catch that" });
        else onTranscript(text.trim());
      } catch (e) {
        showSnackbar({ key: 'voice', message: voiceErrorMessage(e) });
      } finally {
        setState('idle');
        setInterim('');
      }
    },
    [onTranscript],
  );
  releaseRef.current = release;
  useEffect(() => () => clearTimer(), []);
  return { state, interim, elapsed, press, release };
}
